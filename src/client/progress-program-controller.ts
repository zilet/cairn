// @ts-check
// Progress -> Program route controller: SWR fan-out, conductor state, DOM paint, and actions.

type ProgressProgramRecord = Record<string, unknown>;
type ProgressProgramState = import("../contracts/client-api.js").ClientProgramState;
type ProgressStrengthJourney = import("../contracts/client-api.js").ClientStrengthJourney;
type ProgressAnchorSuggestion = import("../contracts/client-api.js").ClientAnchorObjectiveSuggestion;

function isProgressProgramRecord(value: unknown): value is ProgressProgramRecord {
  return !!value && typeof value === "object";
}

function progressProgramRecord(value: unknown): ProgressProgramRecord {
  return isProgressProgramRecord(value) ? value : {};
}

// The quiet invitation into the anchor-lift journey, shown only when nothing is
// chosen yet. A suggestion, never a gate: one tap starts it (the existing create
// path), a second tap dismisses it for a long while.
function strengthSuggestionCardHtml(suggestion: ProgressAnchorSuggestion): string {
  const gap = Number(suggestion.gap_lb);
  const gapText = Number.isFinite(gap) && gap > 0 ? `${gap.toFixed(1)} lb to go` : "within reach";
  const target = Number(suggestion.target_est_1rm);
  const targetAttr = Number.isFinite(target) ? String(target) : "";
  return `<section class="sjourney-card sjourney-suggest reveal" aria-label="Anchor-lift suggestion">
    <div class="sjourney-head"><span class="lbl">Anchor lift · a suggestion</span><span>${escHtml(gapText)}</span></div>
    <h2>${escHtml(suggestion.title)}</h2>
    <div class="sjourney-suggest-detail">${escHtml(suggestion.detail)}</div>
    <div class="sjourney-suggest-basis lbl">${escHtml(suggestion.basis)}</div>
    <div class="sjourney-suggest-actions">
      <button class="draftbtn" type="button" data-sjug-start
        data-sjug-exercise="${escAttr(suggestion.exercise)}"
        data-sjug-kind="${escAttr(suggestion.target_kind)}"
        data-sjug-target="${escAttr(targetAttr)}">Make this my anchor</button>
      <button class="ghostbtn sjourney-suggest-dismiss" type="button" data-sjug-dismiss>Not now</button>
    </div>
  </section>`;
}

// The fallback when the server sent no reason. It renders every day the anchor is
// being protected, so it rotates rather than printing one sentence for weeks.
const PROTECTING_FALLBACKS: readonly string[] = [
  "Relevant pain, injury, or a load constraint takes priority today.",
  "Something open — pain, an injury, or a load constraint — comes first before this climbs again.",
  "Holding here while a pain, injury, or load constraint is still in the picture.",
  "The anchor waits while a current pain, injury, or load constraint leads.",
];

// Recency, the house way: relative by default, exact one hover away. Never a
// bare YYYY-MM-DD in athlete-facing copy.
function sjourneyWhenHtml(iso: string): string {
  const date = String(iso || "").trim();
  if (!date) return "";
  const rel = typeof relAge === "function" ? relAge(date) : date;
  const abs = typeof absDate === "function" ? absDate(date) : date;
  return `<span title="${escAttr(abs)}">${escHtml(rel)}</span>`;
}

function strengthJourneyCardHtml(value: unknown): string {
  const journey = value && typeof value === "object" ? (value as Partial<ProgressStrengthJourney>) : null;
  const objective = journey?.objective, reps = CairnTodaySessionJourney.repsWords(journey); // reps: a bodyweight goal
  if (!journey?.available || !objective?.exercise || !Number.isFinite(Number(objective.target_est_1rm))) {
    return journey?.suggestion ? strengthSuggestionCardHtml(journey.suggestion) : "";
  }
  const current = journey.current?.est_1rm;
  const currentDate = reps ? reps.date : journey.current?.date ? String(journey.current.date) : null;
  // Recency reads relative, precise on hover — never a bare YYYY-MM-DD (DESIGN.md).
  const currentText = reps ? reps.current : Number.isFinite(Number(current))
    ? `${Number(current).toFixed(1)} lb estimated 1RM`
    : "Estimated 1RM not established yet";
  const currentWhen = currentDate ? ` · ${sjourneyWhenHtml(currentDate)}` : "";
  const targetText = reps ? reps.target : `${Number(objective.target_est_1rm).toFixed(1)} lb estimated 1RM target`;
  const gap = journey.gap_lb;
  const completed = objective.status === "completed";
  const gapText = completed
    ? "milestone complete"
    : reps ? reps.gap : Number.isFinite(Number(gap)) && Number(gap) > 0
      ? `${Number(gap).toFixed(1)} lb to rebuild`
      : current == null && journey.latest
        ? "resting"
        : "at the target";
  const phase = String(journey.phase || "establishing").replace(/_/g, " ");
  const trend = journey.trend;
  // Not trained lately: the lift is resting, so no old slope is read out as a present one.
  const trendText = !reps && current == null && journey.latest ? "Not trained lately, so there's no trend to read yet" :
    trend?.direction === "rising" && Number.isFinite(Number(trend.est_1rm_lb_per_week))
      ? `${trend.direction} · about ${Number(trend.est_1rm_lb_per_week).toFixed(1)} lb/week from ${Number(trend.exposures) || 0} exact-lift exposures`
      : trend?.direction
        ? `${trend.direction} · ${Number(trend.exposures) || 0} exact-lift exposures`
        : `${Number(trend?.exposures) || 0} exact-lift exposures logged`;
  const projection = journey.projection
    ? `<div class="sjourney-range"><span class="lbl">Planning range</span><strong>${Number(journey.projection.earliest_weeks)}–${Number(journey.projection.latest_weeks)} weeks</strong><span>${escHtml(journey.projection.caveat)}</span></div>`
    : "";
  const checkpoint = completed
    ? `<div class="sjourney-next"><span class="lbl">Checkpoint</span><strong>Target rebuilt${objective.achieved_date ? ` · ${sjourneyWhenHtml(String(objective.achieved_date))}` : ""}</strong><span>Keep it steady and consolidate this milestone before choosing another goal.</span></div>`
    : journey.phase === "protecting"
      ? `<div class="sjourney-next"><span class="lbl">Checkpoint</span><strong>Hold or ease the anchor</strong><span>${escHtml(journey.projection_withheld_reason || pickDayVariant(PROTECTING_FALLBACKS, localISO(), "sjourney-protecting"))}</span></div>`
      : journey.next_prescription
        ? `<div class="sjourney-next"><span class="lbl">Checkpoint</span><strong>${escHtml(journey.next_prescription.delta_text)}</strong><span>${escHtml(journey.next_prescription.why)}</span></div>`
        : `<div class="sjourney-next"><span class="lbl">Checkpoint</span><strong>Establish the next clean anchor exposure</strong><span>${escHtml(journey.projection_withheld_reason || "Log another exact-lift exposure before Cairn projects the path.")}</span></div>`;
  const support = Array.isArray(journey.planned_support) ? journey.planned_support.slice(0, 3) : [];
  const supportHtml = support.length
    ? `<div class="sjourney-support"><span class="lbl">Strength around it · planned</span>${support.map((item) => `<span><b>${escHtml(item.role)}</b> · ${escHtml(item.exercise)} · ${escHtml(item.why)}</span>`).join("")}</div>`
    : "";
  return `<section class="sjourney-card reveal" aria-label="Strength comeback journey">
    <div class="sjourney-head"><span class="lbl">Anchor lift · ${escHtml(phase)}</span><span>${escHtml(gapText)}</span></div>
    <h2>${escHtml(journey.tracked?.exercise || objective.exercise)}</h2>
    ${journey.tracked ? `<div class="sjourney-trend">Carries your ${escHtml(journey.tracked.from)} goal · swapped in ${sjourneyWhenHtml(String(journey.tracked.since))}</div>` : ""}<div class="sjourney-route"><span>${escHtml(currentText)}${currentWhen}</span><i aria-hidden="true">→</i><span>${escHtml(targetText)}</span></div>
    <div class="sjourney-trend">${escHtml(trendText)}</div>
    ${checkpoint}${supportHtml}${projection}${!completed && objective.id ? `<div class="sjourney-foot"><button class="linkbtn-quiet" type="button" data-sjdrop="${escAttr(String(objective.id))}">Drop this goal</button></div>` : ""}
  </section>`;
}

// ---- multi-anchor: an athlete may be rebuilding several lifts at once --------
// One active objective per lift, so a six-anchor rebuild must not read as a
// single-lift goal. The card expands ONE anchor in full (the primary, or
// whichever row the athlete last opened) and lists the rest as compact rows.

// Where this anchor is, in words. Est-1RM POUNDS are a real measurement and
// print freely; a 0-100 grade, a filled bar, or a "% done" never do — the
// constitution bans them, and strengthJourney.test.js holds this file to it.
function sjourneyRowState(journey: ProgressStrengthJourney): string {
  if (journey.objective?.status === "completed") return "milestone complete";
  if (journey.phase === "protecting") return "protected for now";
  const gap = Number(journey.gap_lb);
  if (Number.isFinite(gap) && gap > 0) return `${gap.toFixed(1)} lb to go`;
  // No exposure yet means there is no estimate to compare — an anchor chosen
  // this morning must not read as one already standing at its target.
  if (!Number.isFinite(Number(journey.current?.est_1rm))) return CairnTodaySessionJourney.repsWords(journey)?.gap ?? (journey.latest ? "not trained lately" : "no exposure logged yet");
  return "at the target";
}

// The direction, spoken. `trend.direction` is the server's word; anything else
// (no exposures yet) says so plainly rather than implying a flat trend.
function sjourneyRowTrend(journey: ProgressStrengthJourney): string {
  if (journey.latest && !journey.current) return "resting";
  switch (journey.trend?.direction) {
    case "rising":
      return "climbing";
    case "falling":
      return "easing back";
    case "stable":
      return "holding";
    default:
      return journey.off_plan ? "off your plan" : "still establishing";
  }
}

function sjourneyAnchorRowHtml(journey: ProgressStrengthJourney): string {
  const objective = journey.objective;
  if (!objective?.exercise) return "";
  const current = Number(journey.current?.est_1rm);
  const target = Number(objective.target_est_1rm);
  const route = journey.reps ? (CairnTodaySessionJourney.repsWords(journey)?.route ?? "") :
    Number.isFinite(current) && Number.isFinite(target)
      ? `${current.toFixed(1)} → ${target.toFixed(1)} lb`
      : Number.isFinite(target)
        ? `${target.toFixed(1)} lb target`
        : "";
  return `<button class="sjourney-other" type="button" data-sjanchor="${escAttr(objective.exercise)}">
    <span class="sjourney-other-main">
      <span class="sjourney-other-name">${escHtml(journey.tracked?.exercise || objective.exercise)}</span>
      <span class="sjourney-other-state">${escHtml(sjourneyRowState(journey))} · ${escHtml(sjourneyRowTrend(journey))}</span>
    </span>
    ${route ? `<span class="sjourney-other-route">${escHtml(route)}</span>` : ""}
    <span class="sjourney-other-arw" aria-hidden="true">›</span>
  </button>`;
}

function strengthAnchorsHtml(journeys: ProgressStrengthJourney[], openExercise: string | null): string {
  const live = journeys.filter((j) => j?.available && j.objective?.exercise);
  if (!live.length) return "";
  const openKey = String(openExercise || "").toLowerCase();
  const primaryIndex = Math.max(
    0,
    live.findIndex((j) => String(j.objective?.exercise || "").toLowerCase() === openKey)
  );
  const primary = live[primaryIndex];
  const rest = live.filter((_, index) => index !== primaryIndex);
  const rows = rest.map((j) => sjourneyAnchorRowHtml(j)).join("");
  // A single anchor renders exactly as it always has — no empty "others" shelf.
  return (
    strengthJourneyCardHtml(primary) +
    (rows
      ? `<section class="sjourney-others reveal" aria-label="Your other anchor lifts">
      <div class="lbl sjourney-others-head">Also rebuilding</div>
      ${rows}
    </section>`
      : "")
  );
}

// The anchor currently expanded on the card. Held here (not in the URL) because
// it is a reading preference inside one screen, not a place you can be.
let strengthAnchorOpen: string | null = null;
let strengthAnchorJourneys: ProgressStrengthJourney[] = [];

// A repaint (its revalidated read changed) reuses the anchors the first paint just asked for; a write reads fresh.
const strengthJourneyReads = new Map<string, { at: number; api: unknown; read: Promise<unknown> }>();
function strengthJourneyRead(deps: ClientProgressProgramControllerDeps, path: string, fresh: boolean): Promise<unknown> {
  const held = strengthJourneyReads.get(path);
  if (!fresh && held && held.api === deps.api && Date.now() - held.at < 5000) return held.read;
  const read = deps.api(path);
  strengthJourneyReads.set(path, { at: Date.now(), api: deps.api, read });
  return read;
}
async function loadStrengthJourney(deps: ClientProgressProgramControllerDeps, fresh = false): Promise<void> {
  // The PLURAL read is the truth — an athlete may hold one active objective per
  // lift. It carries no `suggestion`, so a slate with no anchor at all still
  // asks the singular endpoint for the quiet invitation.
  let journeys: ProgressStrengthJourney[] = [];
  try {
    const res = (await strengthJourneyRead(deps, "/strength-journeys", fresh)) as { journeys?: ProgressStrengthJourney[] } | null;
    journeys = Array.isArray(res?.journeys) ? res.journeys.filter((j): j is ProgressStrengthJourney => !!j) : [];
  } catch { journeys = []; }
  const live = journeys.filter((j) => j?.available && j.objective?.exercise);
  let html = "";
  if (live.length) {
    strengthAnchorJourneys = live;
    html = strengthAnchorsHtml(live, strengthAnchorOpen);
  } else {
    strengthAnchorJourneys = [];
    strengthAnchorOpen = null;
    let single: unknown = null;
    try {
      single = await strengthJourneyRead(deps, "/strength-journey", fresh);
    } catch { single = null; }
    html = strengthJourneyCardHtml(single);
  }
  const slot = deps.view.querySelector("#progStrengthJourneySlot");
  if (!slot) return;
  slot.innerHTML = html;
  wireStrengthAnchors(slot, deps);
  wireStrengthSuggestion(slot, deps);
  wireStrengthDrop(slot, deps);
}

// Tapping another anchor expands it in place — no refetch, no route change; the
// list is already in hand.
function wireStrengthAnchors(slot: Element, deps: ClientProgressProgramControllerDeps): void {
  slot.querySelectorAll<HTMLElement>("[data-sjanchor]").forEach((row) =>
    row.addEventListener("click", () => {
      const exercise = row.dataset.sjanchor || "";
      if (!exercise || !strengthAnchorJourneys.length) return;
      strengthAnchorOpen = exercise;
      slot.innerHTML = strengthAnchorsHtml(strengthAnchorJourneys, strengthAnchorOpen);
      wireStrengthAnchors(slot, deps);
      wireStrengthSuggestion(slot, deps);
      wireStrengthDrop(slot, deps);
    })
  );
}

// Drop the open goal, or its Undo. The Undo is the same row back, as it was first set.
async function changeStrengthGoal(deps: ClientProgressProgramControllerDeps, id: number, change: "drop" | "restore"): Promise<void> {
  const path = change === "drop" ? "/strength-objectives/drop" : "/strength-objectives/restore";
  let result: { changed?: boolean } | null = null;
  try {
    result = (await deps.api(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id }),
    })) as { changed?: boolean } | null;
  } catch { result = null; }
  if (!result?.changed) {
    deps.toast(change === "drop" ? "Couldn't drop that goal. Try again in a bit." : "Couldn't bring that goal back.");
    return;
  }
  (globalThis as { CairnWriteInvalidation?: { invalidateWrite(name: string): unknown } }).CairnWriteInvalidation?.invalidateWrite("strength_goal");
  deps.invalidate("progress:program");
  if (change === "drop") deps.toast("Goal dropped", { action: "Undo", onAction: () => void changeStrengthGoal(deps, id, "restore") });
  else deps.toast("Your goal is back");
  await loadStrengthJourney(deps, true);
}

function wireStrengthDrop(slot: Element, deps: ClientProgressProgramControllerDeps): void {
  const button = slot.querySelector<HTMLButtonElement>("[data-sjdrop]");
  button?.addEventListener("click", () => {
    if (button.disabled) return;
    button.disabled = true;
    void changeStrengthGoal(deps, Number(button.dataset.sjdrop), "drop").finally(() => { button.disabled = false; });
  });
}

// One tap starts the suggested anchor (the existing create path); "Not now"
// quiets it for a long while. Both re-render in place from the fresh read.
function wireStrengthSuggestion(slot: Element, deps: ClientProgressProgramControllerDeps): void {
  const startBtn = slot.querySelector<HTMLElement>("[data-sjug-start]");
  if (startBtn)
    startBtn.addEventListener("click", () => {
      void (async () => {
        const restore = deps.busy(startBtn, "Setting your anchor…");
        const targetRaw = startBtn.getAttribute("data-sjug-target") || "";
        const body: Record<string, unknown> = {
          exercise: startBtn.getAttribute("data-sjug-exercise") || "",
          target_kind: startBtn.getAttribute("data-sjug-kind") || "",
        };
        if (targetRaw) body.target_est_1rm = Number(targetRaw);
        let ok = false;
        try {
          const res = (await deps.api("/strength-journey", {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
          })) as { objective?: unknown; error?: string } | null;
          ok = !!res && !!res.objective;
        } catch {
          ok = false;
        }
        if (ok) {
          deps.toast("Anchor set — your comeback journey starts here");
          deps.invalidate("progress:program");
          await loadStrengthJourney(deps, true);
          return;
        }
        restore();
        deps.toast("Couldn't set that anchor — try again in a bit.");
      })();
    });

  const dismissBtn = slot.querySelector<HTMLElement>("[data-sjug-dismiss]");
  if (dismissBtn)
    dismissBtn.addEventListener("click", () => {
      void (async () => {
        try {
          await deps.api("/strength-journey/suggestion/dismiss", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: "{}",
          });
        } catch { /* best-effort — hide it regardless */ }
        strengthJourneyReads.clear();
        slot.innerHTML = "";
        deps.toast("Set aside — you can choose an anchor anytime");
      })();
    });
}

// The conductor lead for Progress -> Program. Cached as rendered HTML so the
// Program body can collapse the deep read only when a usable focus card exists.
var _progFocusCard: string | undefined;
const PROGRESS_FOCUS_STATE = {
  cardHtml: () => (typeof _progFocusCard === "string" ? _progFocusCard : ""),
  hasFocusCard: () => !!_progFocusCard,
};

Object.assign(globalThis, { CairnProgressFocus: PROGRESS_FOCUS_STATE });

if (typeof window !== "undefined") {
  window.CairnProgressFocus = PROGRESS_FOCUS_STATE;
}

// The recovery-week override asks the same expert-team workflow to reshape next
// week; in Lead mode it announces and lands at the boundary, while explicit
// review posture keeps the legacy proposal boundary.
// instruction rides the same durable /program/evolve job as "Evolve my plan").
const RECOVERY_WEEK_INSTRUCTION =
  "Reshape next week into a RECOVERY (deload) week: cut working-set volume roughly in half, " +
  "keep every movement pattern, keep efforts easy and crisp (3-4 reps in reserve), no new " +
  "exercises and no load PRs — an earned reset after sustained loading, so the athlete comes back stronger.";

// Optional athlete-initiated fresh read. Background evolution uses this same
// shared service; the button is an override, not a periodic replan chore.
async function triggerProgramEvolve(
  btn: Element,
  deps: ClientProgressProgramControllerDeps,
  opts: { instruction?: string; busy?: string; anchor?: string; caption?: string; toast?: string } = {}
): Promise<void> {
  const anchor = opts.anchor || ".prog-evolve-foot";
  const foot = btn.closest(anchor) || btn.parentElement;
  const restore = deps.busy(btn, opts.busy || "Drafting your plan…");
  let cap = foot && foot.querySelector(".prog-evolve-cap");
  if (foot && !cap) {
    cap = document.createElement("div");
    cap.className = "prog-evolve-cap job-cap lbl";
    foot.appendChild(cap);
  }
  const cleanup = () => {
    restore();
    cap?.remove();
  };
  await deps.runOp("evolve_program", opts.instruction ? { instruction: opts.instruction } : {}, {
    path: "/program/evolve",
    anchor,
    caption: opts.caption || "evolve_program",
    guard: () => !document.querySelector(anchor)?.isConnected,
    render: (result: unknown) => {
      cleanup();
      const row = progressProgramRecord(result);
      const autonomy = progressProgramRecord(row.autonomy);
      deps.toast(
        autonomy.pending || autonomy.announced
          ? "Set — your team will land it at the natural boundary"
          : autonomy.tier === "quiet_apply"
            ? "Updated — your plan follows the latest read"
            : opts.toast || "Ready for your review"
      );
      deps.invalidate("progress:program");
      deps.invalidate("plan:coach");
      deps.invalidate("plan:proposals");
      if (deps.state.tab === "progress") deps.renderSelf();
    },
    onFail: () => {
      cleanup();
      deps.toast("Couldn't draft right now — try again in a bit.");
    },
  });
}

// The conductor's stalled-lift lead may carry a one-tap variation swap. Applied
// DETERMINISTICALLY via /program/swap/apply (no agent turn) — the plan follows
// immediately for future sessions; an accepted Today snapshot stays immutable.
// Double-taps are guarded while the request is in flight.
async function applyCoachingFocusSwap(btn: Element, deps: ClientProgressProgramControllerDeps): Promise<void> {
  const el = btn instanceof HTMLElement ? btn : null;
  if (el?.dataset.busy === "1") return;
  if (el) el.dataset.busy = "1";
  const from = btn.getAttribute("data-swap-from") || "";
  const to = btn.getAttribute("data-swap-to") || "";
  const restore = deps.busy(btn, "Rotating it in…");
  let result: { ok?: boolean; error?: string; message?: string } | null = null;
  try {
    result = (await deps.api("/program/swap/apply", {
      method: "POST",
      // Content-Type is MANDATORY here — api() does not auto-set it (a past bug).
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ from, to }),
    })) as { ok?: boolean; error?: string; message?: string } | null;
  } catch {
    result = null;
  }
  if (result?.ok) {
    deps.toast("Weekly plan updated — today’s accepted session stays the same.");
    deps.invalidate("progress:program");
    deps.invalidate("plan:coach");
    deps.invalidate("plan:proposals");
    if (deps.state.tab === "progress") deps.renderSelf();
    return;
  }
  deps.toast(result?.error || "Couldn't rotate that in right now.");
  restore();
  if (el) el.dataset.busy = "";
}

async function renderProgressProgram(deps: ClientProgressProgramControllerDeps): Promise<unknown> {
  deps.headerTitle.textContent = "Program";
  deps.state.progressSeg = "program";
  const token = deps.nextToken();
  const peek = deps.peekCached<ProgressProgramState>("progress:program");
  if (!peek) deps.view.innerHTML = deps.skeletonHtml("program", 3);
  if (typeof CairnTrainFanIn !== "undefined") CairnTrainFanIn.prime("program"); // one /train-home trip answers the screen's reads

  // Fetch the conductor in parallel. It never blocks the warm Program paint; if the
  // card presence changes, repaint from the cached program-state payload.
  deps
    .api("/coaching-focus")
    .then((focus) => {
      // headline:false — "Where to focus" is said once, on Train; Program holds the
      // plan beneath it (lead actions, alongside, the next check-in) and links back.
      // blockLine:false — this screen already owns block truth via the pblock
      // card's "Current block · week N of M"; stating the week twice is noise.
      const card =
        typeof coachingFocusCardHtml === "function"
          ? coachingFocusCardHtml(focus as ClientCoachingFocus | null | undefined, { blockLine: false, actions: true, headline: false })
          : "";
      const prev = _progFocusCard;
      _progFocusCard = card;
      if (card === prev) return;
      if (!card && (prev === undefined || prev === "")) return;
      if (deps.isCurrent(token) && deps.state.tab === "progress" && deps.state.progressSeg === "program") {
        const cached = deps.peekCached<ProgressProgramState>("progress:program");
        if (cached) paintProgressProgramBody(cached.data, deps);
      }
    })
    .catch(() => {});

  return deps.paintSWR({
    key: "progress:program",
    path: "/program-state",
    peek,
    token,
    tab: "progress",
    render: (data: ProgressProgramState) => paintProgressProgramBody(data, deps),
  });
}

// The week-ahead section's frame. The look-ahead modules ride the same lazy Train
// bundle; a typeof guard keeps the landing whole wherever they are absent.
function programWeekSectionHtml(): string {
  return typeof CairnProgramWeek !== "undefined" ? CairnProgramWeek.sectionHtml("") : "";
}

function mountProgramWeekAhead(deps: ClientProgressProgramControllerDeps): void {
  if (typeof CairnProgramWeekController === "undefined") return;
  const host = deps.view.querySelector<HTMLElement>("[data-pahead]");
  if (!host) return;
  CairnProgramWeekController.mount(host, {
    peekCached: (key) => deps.peekCached(key),
    cachedApi: (path, options) => cachedApi(path, options as CachedApiOptions<unknown>),
    // The empty state's door into the editor: the section's own "Edit plan", the
    // Train leaf wired with the landing, so both open the editor the same way.
    editPlan: () => host.querySelector<HTMLElement>('[data-train-leaf="plan"]')?.click(),
    // A door with words (the lifting-weekdays ask) opens Ask with them in the composer.
    ask: (text) => {
      if (text && typeof gotoChatWith === "function") gotoChatWith(text);
      else if (typeof activateTab === "function") activateTab("chat");
    },
  });
}

function paintProgressProgramBody(data: ProgressProgramState, deps: ClientProgressProgramControllerDeps): void {
  const head = deps.segmentHtml("program");
  const lifts = data.lifts;
  const volume = data.volume;
  const meso = data.mesocycle || null;
  const endurance = data.endurance || null;
  const hybrid = data.hybrid || null;
  const headline = data.headline || "";
  const adaptations = data.adaptations_due;

  // The week ahead leads the landing: the plan, read-only, a row a day. The editor is
  // its quiet "Edit plan" (the Train leaf the deeper row also opens). No hero: the
  // shell header already names the page "Program", and a second title would repeat it.
  const weekAhead = programWeekSectionHtml();

  if (typeof trainNavSetLifting === "function") trainNavSetLifting(data);
  // Lifting does not belong here: the week (and any running) is the whole landing.
  if ((data as { no_lifting?: unknown }).no_lifting) {
    deps.view.innerHTML =
      head + weekAhead + (endurance ? enduranceBlockHtml(endurance, 2) : "") + `<div data-train-deeper-slot></div>`;
    deps.wireSegments();
    mountProgramWeekAhead(deps);
    return;
  }

  if (!lifts.length && !volume.length && !meso && !endurance && !hybrid) {
    deps.view.innerHTML =
      head +
      weekAhead +
      `<div id="progStrengthJourneySlot" class="sjourney-slot"></div>` +
      deps.empty(
        deps.art("exercise", "barbell squat"),
        "Not enough data yet — log a few sessions and your program intelligence will read here."
      ) +
      `<div data-train-deeper-slot></div>`;
    deps.wireSegments();
    mountProgramWeekAhead(deps);
    void loadStrengthJourney(deps);
    return;
  }

  // The lift count ("Fifteen lifts, all climbing.") reads under the week, over the lifts it counts.
  const heroVoice = programHeroVoice(lifts, deps.countWord, data.capability);
  const liftsVoiceHtml = `<div id="progCapSlot"></div>` + (heroVoice
    ? `<div class="prog-lifts-voice reveal" style="${stagger(3)}"><h2 class="prog-lifts-line">${escHtml(heroVoice.line)}</h2>${
        heroVoice.fact ? `<div class="prog-lifts-fact lbl">${escHtml(heroVoice.fact)}</div>` : ""
      }</div>`
    : "");

  const conductor = CairnProgressFocus.cardHtml();
  const hasConductor = !!conductor;
  const headlineHtml = headline
    ? `<div class="prog-headline reveal" style="${stagger(1)}">${escHtml(headline)}</div>`
    : "";

  const testSlot = `<div id="progTestSlot" class="ptest-slot reveal" style="${stagger(1)}"></div>`;
  const strengthJourneySlot = `<div id="progStrengthJourneySlot" class="sjourney-slot" style="${stagger(1)}"></div>`;
  const perfSlot = `<div id="progPerfSlot" class="pperf-slot reveal" style="${stagger(2)}"></div>`;
  const blockSlot = `<div id="progBlockSlot" class="pblock-slot reveal" style="${stagger(2)}"></div>`;
  const adjustSlot = `<div id="progAdjustSlot" class="padj-slot reveal" style="${stagger(3)}"></div>`;
  const muscleSlot = `<div id="progMuscleSlot" class="pmus-slot reveal" style="${stagger(3)}"></div>`;
  const dexaSlot = `<div id="progDexaSlot" class="pdexa-slot reveal" style="${stagger(3)}"></div>`;
  const adaptHtml = adaptations.length ? adaptationsHtml(adaptations, 4) : "";

  const liftsHtml = curatedLiftsHtml(lifts, 5);

  const volumeHtml = volume.length
    ? `<div class="pvol-head lbl reveal" style="${stagger(2)}">Weekly volume by muscle</div>` +
      volumeBlockHtml(volume, 3)
    : "";
  const mesoHtml = meso ? mesoBlockHtml(meso, 4) : "";
  const endHtml = endurance ? enduranceBlockHtml(endurance, 5) : "";
  const hybridHtml = hybrid ? hybridLoadCardHtml(hybrid, 5) : "";

  const evolveFoot = `<div class="prog-evolve-foot reveal" style="${stagger(7)}">
    <button class="draftbtn prog-evolve-btn" id="progEvolveBtn" type="button">Ask team for a fresh program read</button>
    <span class="prog-evolve-note lbl">Optional override — your team already monitors and adapts the program in the background</span>
    <button id="progTidyBtn" class="ghostbtn" style="width:100%;text-align:center;padding:9px;margin-top:11px" type="button">Tidy exercise names</button>
    <span class="prog-evolve-note lbl">Different logs name the same lift differently — Cairn merges duplicates so each one tracks as one line. Runs automatically as you log.</span>
    <div id="progMergeSuggestSlot" class="exmerge-list"></div>
  </div>`;

  // The focus plan repeats Today's Brief, so it rides folded under the week. The fold is
  // named for what it holds: "Where to focus ›" inside it is the link that leaves.
  const focusFold = hasConductor
    ? `<details class="full-read prog-focus-fold reveal" style="${stagger(2)}">
        <summary>The focus plan</summary>
        <div class="full-read-body">${conductor}</div>
      </details>`
    : "";
  const deeperSlot = `<div data-train-deeper-slot></div>`;
  const readsHtml = testSlot + perfSlot + blockSlot + adjustSlot + muscleSlot + dexaSlot + adaptHtml;
  const loadHtml = volumeHtml + mesoHtml + endHtml + hybridHtml;

  // Train's own page already lays the week out day by day, so here it waits folded.
  const weekFold = `<details class="full-read prog-week-fold reveal">
      <summary>Day by day, this week and next</summary>
      <div class="full-read-body">${weekAhead}</div>
    </details>`;

  let html = "";
  if (hasConductor) {
    html =
      head +
      weekFold +
      focusFold +
      strengthJourneySlot +
      liftsVoiceHtml +
      liftsHtml +
      `<details class="full-read reveal" style="${stagger(6)}">
        <summary>The full read</summary>
        <div class="full-read-body">${headlineHtml + readsHtml + loadHtml}</div>
      </details>` +
      deeperSlot +
      evolveFoot;
  } else {
    html =
      head +
      weekFold +
      headlineHtml +
      strengthJourneySlot +
      readsHtml +
      liftsVoiceHtml +
      liftsHtml +
      loadHtml +
      deeperSlot +
      evolveFoot;
  }

  deps.view.innerHTML = html;
  deps.wireSegments();
  mountProgramWeekAhead(deps);
  deps.runCountUps(deps.view);
  // Every lift row (full, compact, or long-tail variant) carries data-guide;
  // wireGuides opens the exercise detail on tap.
  wireGuides(deps.view);

  void loadStrengthJourney(deps);
  if (typeof loadCapability === "function") void loadCapability();
  const evolveBtn = deps.view.querySelector("#progEvolveBtn");
  if (evolveBtn)
    evolveBtn.addEventListener("click", () => {
      void triggerProgramEvolve(evolveBtn, deps);
    });

  // The conductor's recovery lead: one tap drafts next week as a recovery week
  // (a reviewable proposal — the button acts, the surrounding lead row still
  // navigates; focusRouteTarget ignores [data-cfocus-act] clicks).
  const recoveryBtn = deps.view.querySelector('[data-cfocus-act="recovery-week"]');
  if (recoveryBtn)
    recoveryBtn.addEventListener("click", () => {
      void triggerProgramEvolve(recoveryBtn, deps, {
        instruction: RECOVERY_WEEK_INSTRUCTION,
        busy: "Drafting your recovery week…",
        anchor: ".cfocus-lead",
        caption: "recovery_week",
        toast: "Recovery week ready for your review",
      });
    });

  // The conductor's stalled-lift lead: one tap rotates a variation into the plan
  // (deterministic apply; the surrounding lead row still navigates).
  deps.view.querySelectorAll<HTMLElement>('[data-cfocus-act="swap"]').forEach((swapBtn) => {
    swapBtn.addEventListener("click", () => {
      void applyCoachingFocusSwap(swapBtn, deps);
    });
  });

  const tidyBtn = deps.view.querySelector("#progTidyBtn");
  if (tidyBtn)
    tidyBtn.addEventListener("click", () => {
      void tidyExerciseNames(tidyBtn, deps);
    });

  loadPerformance();
  loadProgramBlock();
  loadProgramAdjustments();
  loadTestWeek();
  loadMuscleTrajectory();
  loadDexaTargeting("progDexaSlot");
}

// "Tidy exercise names" merges duplicate movements so each lift tracks as one line.
async function tidyExerciseNames(btn: Element, deps: ClientProgressProgramControllerDeps): Promise<void> {
  const restore = deps.busy(btn, "tidying…");
  let result: unknown = null;
  try {
    result = await deps.api("/exercises/reconcile-names", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
  } catch {
    result = null;
  }
  restore();
  const row = progressProgramRecord(result);
  if (!isProgressProgramRecord(result) || row.ok === false) {
    deps.toast("Couldn't tidy names — try again.");
    return;
  }
  const n = Number(row.aligned ?? row.applied) || 0;
  // A later wave folds duplicate movements into one tracked line (and can correct
  // the muscle group in the process); read the additive fields defensively so this
  // branch works standalone.
  const merged = Array.isArray(row.merged) ? row.merged.length : 0;
  const groupsFixed = Number(row.groups_fixed) || 0;
  // A landed rename or casing retitle is a tidied name too — count it with the aliases.
  const renamedCount =
    (Array.isArray(row.renamed) ? row.renamed.length : 0) + (Array.isArray(row.retitled) ? row.retitled.length : 0);
  const tidied = n + renamedCount;
  let msg =
    tidied && merged
      ? `Tidied ${tidied} name${tidied === 1 ? "" : "s"} · merged ${merged} duplicate${merged === 1 ? "" : "s"}`
      : tidied
        ? `Tidied ${tidied} exercise name${tidied === 1 ? "" : "s"}`
        : merged
          ? `Merged ${merged} duplicate${merged === 1 ? "" : "s"}`
          : "";
  if (groupsFixed) {
    const groupBit = `${msg ? "fixed" : "Fixed"} ${groupsFixed} muscle group${groupsFixed === 1 ? "" : "s"}`;
    msg = msg ? `${msg} · ${groupBit}` : groupBit;
  }
  if (!msg) msg = "Names already tidy";
  deps.toast(msg);

  // Lower-confidence merge candidates the agent found (structurally related but
  // not auto-applied) get a one-tap review card. Rendered into the dedicated slot
  // right after the Tidy button; a subsequent full repaint below (when a
  // deterministic change also happened this run) will replace it like any other
  // slot, same as the rest of this screen's async cards.
  const suggested = Array.isArray(row.suggested) ? (row.suggested as ExerciseMergeSuggestion[]) : [];
  const renames = Array.isArray(row.rename_suggested) ? (row.rename_suggested as ExerciseRenameSuggestion[]) : [];
  const suggestSlot = deps.view.querySelector("#progMergeSuggestSlot");
  if (suggestSlot) {
    suggestSlot.innerHTML = suggested.length || renames.length ? mergeSuggestionsInnerHtml(suggested, renames) : "";
    if (suggested.length) wireMergeSuggestions(suggestSlot, suggested, deps);
    if (renames.length) wireRenameSuggestions(suggestSlot, renames, deps);
  }

  if (tidied || merged || groupsFixed) {
    deps.invalidate("progress:program");
    deps.renderSelf();
  }
}

const CAIRN_PROGRESS_PROGRAM_CONTROLLER = {
  focus: PROGRESS_FOCUS_STATE,
  render: renderProgressProgram,
  paint: paintProgressProgramBody,
  triggerProgramEvolve,
  tidyExerciseNames,
  strengthJourneyCardHtml,
  strengthAnchorsHtml,
  loadStrengthJourney,
};

Object.assign(globalThis, { CairnProgressProgramController: CAIRN_PROGRESS_PROGRAM_CONTROLLER });

if (typeof window !== "undefined") {
  window.CairnProgressProgramController = CAIRN_PROGRESS_PROGRAM_CONTROLLER;
}
