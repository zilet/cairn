// @ts-check
// Train's navigation is ONE level. The Progress views fold into 4 top GROUPS, and
// each group has one LANDING leaf that wears the group bar (Train → This week, the
// dated agenda; Program → the Program read, Intake → today's food then the weeks,
// Body → Weight). Every other leaf sits
// one tap deeper: its landing lists it as a hairline row, and the leaf itself wears
// one quiet "‹ Group" step back instead of a second row of tabs. The ROUTE stays the
// leaf (/app/train/<leaf>), so every deep link is unchanged: the old landing, the
// overview (/app/train/overview), is the Progress leaf now, listed first under This
// week. ui-segments-client.ts wires what this module builds.

type TrainNavSegment = readonly [string, string];
type TrainNavApi = {
  GROUPS: readonly TrainNavSegment[];
  groupOf(leaf: unknown): string;
  landingOf(group: string): string;
  isLanding(leaf: string): boolean;
  /** The nav a leaf wears: the group bar on a landing, the step back elsewhere. */
  navHtml(activeLeaf: string): string;
  /** A landing's rows into its deeper leaves ("" on a deeper leaf). */
  deeperHtml(activeLeaf: string, showEndurance: boolean): string;
  setLifting(payload: unknown): void;
};

const TRAIN_NAV_GROUPS: readonly TrainNavSegment[] = [
  ["train", "Train"],
  ["program", "Program"],
  ["fuel", "Intake"],
  ["body", "Body"],
];
// Each group's leaves, its landing first.
const TRAIN_NAV_GROUP_LEAVES: Record<string, readonly string[]> = {
  train: ["week", "overview", "sessions", "trend", "volume", "endurance", "calendar"],
  program: ["program", "plan"],
  // "menu" is a cross-view row (like Program's "plan"): it opens the week menu on Today.
  // The landing, Intake, opens on TODAY's food (intake-screen.ts) and holds the composer.
  fuel: ["intake", "energy", "menu"],
  body: ["weight", "measurements"],
};
// A deeper leaf's row on its landing: a plain name and one muted line on what sits
// behind it. Words only; the numbers live one tap deeper.
const TRAIN_NAV_DEEPER_ROWS: Record<string, readonly [string, string]> = {
  overview: ["Progress", "Where to focus, what moved, muscle by muscle"],
  sessions: ["History", "Every session, lift by lift"],
  trend: ["Lift trends", "Estimated 1RM over time, one lift at a time"],
  volume: ["Volume", "Working sets by muscle, the last 30 days"],
  endurance: ["Endurance", "Runs and rides, the week and the build"],
  calendar: ["Calendar", "Twelve weeks of training at a glance"],
  plan: ["Edit the plan", "The days, the lifts and their targets"],
  energy: ["Energy balance", "What you burn against what you eat"],
  menu: ["This week's menu", "The team's meal ideas, day by day, with recipes"],
  measurements: ["Measurements", "Tape sites and what they add up to"],
};

function trainNavGroupOf(leaf: unknown): string {
  const key = String(leaf || "");
  return Object.keys(TRAIN_NAV_GROUP_LEAVES).find((group) => TRAIN_NAV_GROUP_LEAVES[group].includes(key)) || "train";
}
function trainNavLandingOf(group: string): string {
  return (TRAIN_NAV_GROUP_LEAVES[group] || TRAIN_NAV_GROUP_LEAVES.train)[0];
}
function trainNavIsLanding(leaf: string): boolean {
  return trainNavLandingOf(trainNavGroupOf(leaf)) === leaf;
}
function trainNavGroupLabel(group: string): string {
  return (TRAIN_NAV_GROUPS.find(([key]) => key === group) || TRAIN_NAV_GROUPS[0])[1];
}

// Intake's deeper leaves (Energy) carry a primary "Log a meal" action directly under the
// step back that mounts the food composer in place via the shell's mountFuelLog. The
// landing needs none: it opens on today's food with the composer in it.
function trainNavFuelPointerHtml(): string {
  return `<div class="train-fuel-log" data-intake-log-wrap><button class="btn btn-solid train-fuel-log-btn" type="button" data-intake-log-btn aria-expanded="false" aria-controls="intakeLogSlot">Log a meal</button><div id="intakeLogSlot" class="train-fuel-log-slot" data-intake-log-slot></div></div>`;
}

// A landing wears the group bar (its buttons carry data-proggroup) plus a hidden
// marker that tells wireSeg to lay the landing's deeper rows in; a deeper leaf
// wears only its step back.
function trainNavHtml(activeLeaf: string): string {
  const group = trainNavGroupOf(activeLeaf);
  const pointer = group === "fuel" && !trainNavIsLanding(activeLeaf) ? trainNavFuelPointerHtml() : "";
  if (!trainNavIsLanding(activeLeaf)) {
    return `<button class="home-back linkbtn linkbtn-plain train-crumb" type="button" data-train-leaf="${escAttr(trainNavLandingOf(group))}">‹ ${escHtml(trainNavGroupLabel(group))}</button>${pointer}`;
  }
  const bar = CairnUi.segmentedHtml({ items: TRAIN_NAV_GROUPS, active: group, label: "Train sections", attr: "proggroup" });
  return `${bar}<span hidden data-train-landing="${escAttr(activeLeaf)}"></span>`;
}

// The server's "lifting does not belong here" (`no_lifting` on a payload the view
// already loads), null otherwise. Each Train paint states it before the rows matter.
let trainNavNoLifting: import("../contracts/lifting-screens.js").NoLiftingScreens | null = null;

/** The last answer taken (null while lifting belongs on the screens). */
function trainNavLiftingOff(): import("../contracts/lifting-screens.js").NoLiftingScreens | null {
  return trainNavNoLifting;
}

/** The one quiet way back, in words: it opens Ask with their own sentence. */
function startLiftingHtml(): string {
  return `<button class="linkbtn linkbtn-plain" type="button" data-pahead-ask="I'd like to start lifting. Where should I begin?">Want to start lifting? Tell the coach</button>`;
}

/** A deeper row's words when they do not lift: null leaves the row out. */
function trainNavPlainMeta(leaf: string, meta: string): string | null {
  const read = trainNavNoLifting;
  if (!read) return meta;
  if (leaf === "plan") return null;
  if (leaf === "trend" || leaf === "volume") return read.history ? "Your past lifting, over time" : null;
  if (leaf === "sessions") return read.history ? "Every session you've logged" : null;
  if (leaf === "overview") return "What you've been doing lately";
  if (leaf === "calendar") return "Twelve weeks at a glance";
  return meta;
}

/** Take a payload's answer, and re-say any deeper rows already on screen. */
function trainNavSetLifting(payload: unknown): void {
  if (!payload || typeof payload !== "object") return;
  trainNavNoLifting = (payload as { no_lifting?: typeof trainNavNoLifting }).no_lifting || null;
  if (typeof document === "undefined") return;
  // In place: each row keeps the listener the shell wired on it.
  document.querySelectorAll<HTMLElement>(".train-deeper [data-train-leaf]").forEach((row) => {
    const leaf = String(row.dataset.trainLeaf || "");
    const words = TRAIN_NAV_DEEPER_ROWS[leaf]?.[1];
    if (!words) return;
    const meta = trainNavPlainMeta(leaf, words);
    const line = row.querySelector(".train-deeper-meta");
    if (meta == null) row.remove();
    else if (line && line.textContent !== meta) line.textContent = meta;
  });
}

// Endurance is listed only for an athlete who runs (the leaf itself is always
// routable, and a deep link to it always has its step back).
function trainNavDeeperHtml(activeLeaf: string, showEndurance: boolean): string {
  if (!trainNavIsLanding(activeLeaf)) return "";
  const group = trainNavGroupOf(activeLeaf);
  const rows = TRAIN_NAV_GROUP_LEAVES[group]
    .filter((leaf) => leaf !== activeLeaf && TRAIN_NAV_DEEPER_ROWS[leaf] && (leaf !== "endurance" || showEndurance))
    .map((leaf) => {
      const [name, words] = TRAIN_NAV_DEEPER_ROWS[leaf];
      const meta = trainNavPlainMeta(leaf, words);
      if (meta == null) return "";
      return `<button class="train-deeper-row" type="button" data-train-leaf="${escAttr(leaf)}">
      <span class="train-deeper-main"><span class="train-deeper-name">${escHtml(name)}</span><span class="train-deeper-meta">${escHtml(meta)}</span></span>
      <span class="train-deeper-arw" aria-hidden="true">›</span>
    </button>`;
    })
    .join("");
  if (!rows) return "";
  const kicker = group === "train" ? "Deeper" : `More in ${trainNavGroupLabel(group)}`;
  return `<nav class="train-deeper" aria-label="${escAttr(kicker)}"><div class="lbl train-deeper-kick">${escHtml(kicker)}</div>${rows}</nav>`;
}

const CAIRN_TRAIN_NAV: TrainNavApi = {
  GROUPS: TRAIN_NAV_GROUPS,
  groupOf: trainNavGroupOf,
  landingOf: trainNavLandingOf,
  isLanding: trainNavIsLanding,
  navHtml: trainNavHtml,
  deeperHtml: trainNavDeeperHtml,
  setLifting: trainNavSetLifting,
};

Object.assign(globalThis, {
  CairnTrainNav: CAIRN_TRAIN_NAV,
  trainNavSetLifting,
  trainNavLiftingOff,
  startLiftingHtml,
});
