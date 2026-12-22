// @ts-check
// What the team changed lately, on Today (docs/DESIGN.md "Today"): ONE line — how many
// changes, one of them named — into Ask › Changes, where each row has its reason and its
// Undo. Three things never fold into that line: a change that genuinely waits on the
// athlete (a goal or clinical draft: the one question card, answered inline), a change about
// health, recovery or food (its own row with its Undo), and today's own session (the move
// notice by the lift card, today-move-notice-client.ts). Pure string builders over
// GET /api/today-digest (src/domain/today/today-digest.ts) and the agenda's
// `draft-proposals` candidate; every server string is escaped. Lives in the lazy
// today-ahead bundle (CairnTodayAhead mounts it).

type TodayDigestRead = import("../contracts/today-digest.js").TodayDigest;
type TodayDigestChangeRow = import("../contracts/today-digest.js").TodayDigestChange;
type TodayDigestAsk = import("../contracts/client.js").ClientTodayAgendaCandidate;

(() => {
  function undoButton(change: TodayDigestChangeRow): string {
    if (!change.undo?.available) return "";
    const fallback = change.state === "announced" ? "Hold" : "Undo";
    const button = CairnDecisionUndo.buttonHtml({ id: change.id, label: fallback, attr: "tdg-undo", className: "tdg-undo" });
    // The server's own words name the concrete effect even when the tap says "Undo".
    return change.undo.label ? button.replace("<button ", `<button title="${escAttr(change.undo.label)}" `) : button;
  }

  // A change that stands on its own (a calorie target, a recovery week, a health hold): its title.
  function changeRowHtml(change: TodayDigestChangeRow): string {
    return `<div class="tdg-row is-titled" data-tdg-row="${escAttr(change.id)}">
      <span class="tdg-arrow is-same" aria-hidden="true">•</span>
      <div class="tdg-what"><span class="tdg-ex">${escHtml(change.title)}</span>${change.status_line ? `<small>${escHtml(change.status_line)}</small>` : ""}</div>
      <div class="tdg-val">${undoButton(change)}</div>
    </div>`;
  }

  /** How many rows a change takes in full: one per lift, or one for a change about no lift. */
  function rowCount(change: TodayDigestChangeRow): number {
    return Array.isArray(change.moves) && change.moves.length ? change.moves.length : 1;
  }

  function askHtml(ask: TodayDigestAsk | null | undefined): string {
    if (!ask) return "";
    const payload = (ask.action?.payload ?? null) as { proposal_id?: unknown; count?: unknown } | null;
    const id = Number(payload?.proposal_id);
    const count = Number(payload?.count) || 1;
    const question = String(ask.body || ask.title || "").trim();
    if (!question) return "";
    const answers =
      id > 0
        ? `<button class="btn btn-solid" type="button" data-tdg-apply="${escAttr(id)}">Yes, make the change</button><button class="btn" type="button" data-tdg-keep="${escAttr(id)}">Keep my plan</button>`
        : `<button class="btn" type="button" data-tdg-review>Review</button>`;
    const more =
      count > 1 && id > 0
        ? `<button class="linkbtn-quiet" type="button" data-tdg-review>${escHtml(`${count - 1} more waiting`)}</button>`
        : "";
    return `<div class="tdg-ask" role="group" aria-label="A question for you">
      <span class="lbl tdg-ask-k">One question</span>
      <p class="tdg-ask-q">${escHtml(question)}</p>
      <div class="tdg-ask-btns">${answers}<button class="linkbtn-quiet" type="button" data-tdg-talk="${escAttr(question)}">Talk it through</button>${more}</div>
    </div>`;
  }

  // The Changes feed says what a row is about (`domain`) and why. The plan's ordinary moves
  // fold into the one line. Anything about health, recovery or food, any change made to
  // protect the body, and any row the feed cannot speak for keeps its own row.
  const FOLDS = new Set(["training", "lifestyle"]);
  const PROTECTIVE =
    /\b(pain\w*|injur\w*|symptom\w*|hurt\w*|ach(e|es|ing)|sore(ness)?|flare\w*|protect\w*|medic(?!ine[ -]balls?\b)\w*|clinic\w*|doctor|illness|sick|blood pressure|deload|recovery week)\b/i;
  type FeedRow = import("../contracts/brain-changes.js").ClientBrainChange;

  const foldsRow = (row: FeedRow): boolean => FOLDS.has(row.domain) && !PROTECTIVE.test(`${row.title} ${row.why || ""}`);

  // The digest carries a capped list; a change that must stand on its own is looked for in
  // the feed as well, by the digest's own window, so the cap can never fold one away.
  function missedRows(digest: TodayDigestRead, feed: readonly FeedRow[]): TodayDigestChangeRow[] {
    const has = new Set(digest.changes.map((change) => change.id));
    const back = (days: number): string => {
      const d = new Date(`${digest.as_of}T12:00:00`);
      d.setDate(d.getDate() - days);
      return localISO(d);
    };
    return feed
      .filter(
        (row) =>
          !has.has(row.id) &&
          (row.state === "announced" || (row.state === "applied" && row.day >= back(row.new ? 2 : 1))) &&
          !foldsRow(row)
      )
      .map((row) => ({ id: row.id, state: row.state as "applied" | "announced", title: row.title, status_line: row.status_line, moves: [], undo: row.undo, new: row.new }));
  }

  const WHEN: Record<string, string> = { Overnight: "since last night", "Since you last looked": "since you last looked" };

  /** The one move the line names: a load that came down first, else the newest. */
  function leadText(changes: TodayDigestChangeRow[]): string {
    const moves = changes.flatMap((change) => (Array.isArray(change.moves) ? change.moves : []));
    const lead = moves.find((move) => move.direction === "down") || moves[0];
    if (!lead) return changes[0]?.title || "";
    const unit = /\s\S+$/.exec(lead.to_text)?.[0] ?? "";
    const from = lead.from_text && unit && lead.from_text.endsWith(unit) ? lead.from_text.slice(0, -unit.length) : lead.from_text;
    return `${lead.exercise} ${from ? `${from} → ` : ""}${lead.to_text}`;
  }

  /**
   * Today's part of the digest: the one question, any change that must stand on its own,
   * then ONE line for the rest into Ask › Changes, where every row is told in full with
   * its Undo. "" when the team changed nothing and asks nothing. `today` is set while
   * today's lift is open: the changes already standing by it (`notices`) are left out, and
   * none that lands on it is the one named.
   */
  function digestHtml(
    digest: TodayDigestRead | null | undefined,
    ask?: TodayDigestAsk | null,
    feed: readonly FeedRow[] = [],
    today?: { date: string; notices: readonly number[] } | null
  ): string {
    const noticed = new Set(today?.notices ?? []);
    const sent = Array.isArray(digest?.changes) ? digest!.changes : [];
    const changes = sent.filter((change) => !noticed.has(change.id));
    const question = askHtml(ask);
    if (!sent.length && !question) return "";
    const rows = new Map(feed.map((row) => [row.id, row]));
    const folds = (change: TodayDigestChangeRow): boolean => {
      const row = rows.get(change.id);
      return row ? foldsRow(row) : !!change.moves?.length;
    };
    const folded = changes.filter(folds);
    const apart = sent.length
      ? [...changes.filter((change) => !folds(change)), ...missedRows(digest!, feed).filter((change) => !noticed.has(change.id))]
      : [];
    // The server's own total also counts the changes past its capped list.
    const carried = sent.reduce((n, change) => n + rowCount(change), 0);
    const total = Math.max(carried, Number(digest?.total_rows) || 0);
    const apartRows = [...apart, ...sent.filter((change) => noticed.has(change.id))].reduce((n, change) => n + rowCount(change), 0);
    // A notice past the capped list is still in the server's total.
    const unsent = Math.min(total - carried, [...noticed].filter((id) => !sent.some((change) => change.id === id)).length);
    const count = Math.max(0, total - apartRows - unsent);
    if (!count && !apart.length && !question) return ""; // all of it already stands by the lift
    const words = `${count} ${apart.length ? "more " : ""}change${count === 1 ? "" : "s"}`;
    const lead = leadText(folded.filter((change) => !today || rows.get(change.id)?.open_day !== today.date));
    const line = !count && !apart.length
      ? ""
      : `<button class="tdg-line" type="button" data-tdg-all><span class="tdg-line-t"><span class="tdg-line-n">${
          count > 0 ? `<b>${words}</b> ${WHEN[digest?.when || ""] || "lately"}` : "What the team changed"
        }</span>${count > 0 && lead ? `<span class="tdg-line-lead">${escHtml(lead)}</span>` : ""}</span><span class="tdg-line-go">See all ›</span></button>`;
    return `<section class="tdg" aria-label="What the team did">
      ${question}
      ${apart.length ? `<div class="tdg-moves">${apart.map(changeRowHtml).join("")}</div>` : ""}
      ${line}
    </section>`;
  }

  const CAIRN_TODAY_DIGEST = { html: digestHtml, askHtml };

  Object.assign(globalThis, { CairnTodayDigest: CAIRN_TODAY_DIGEST });
})();
