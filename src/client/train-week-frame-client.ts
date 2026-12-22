// @ts-check
// ---------- Train: This week, the frame (train-week-client.ts paints into it) ----------
// The group bar, the landing and the deeper rows (Progress first). With nothing held, the
// landing is a skeleton shaped like it — the next session's card over the week's label
// and its seven rows — and the deeper rows wait HIDDEN under it, so when the reads land
// the skeleton gives way to the whole landing in one paint and nothing on screen moves
// (twkPaint swaps in `slotsHtml` and unhides the deeper rows together).
//
// LAZY ("train" bundle, ahead of train-week-client.js). Caller text is escaped.
{
  const BIG = `<div class="twk-big" role="group" aria-label="Big lifts" data-twk-big hidden></div>`;

  /** The cold skeleton: the next session's card, then the week's label and its seven rows. */
  function skeletonHtml(): string {
    const rows = Array.from({ length: 7 }, () => `<div class="hshimmer pahead-skel-row"></div>`).join("");
    const lines = Array.from({ length: 3 }, () => `<div class="hshimmer twk-skel-l"></div>`).join("");
    const card = `<div class="card twk-next twk-skel-next"><div class="hshimmer twk-skel-k"></div><div class="hshimmer twk-skel-t"></div>${lines}</div>`;
    return `<div class="twk-skel" aria-busy="true" aria-label="This week">${card}<div class="pahead-skel"><div class="hshimmer pahead-skel-k"></div>${rows}</div></div>`;
  }

  /** The landing's slots: the next session, the big lifts, the week's days, next week. */
  function slotsHtml(): string {
    return `<div class="twk-next-slot" data-twk-next></div>${BIG}
    <div data-twk-days></div>
    <div class="twk-week pahead-group" data-twk-ahead hidden></div>`;
  }

  /** The frame: the landing's slots when a read is held, else the skeleton with the deeper rows hidden. */
  function frameHtml(held: boolean): string {
    return `${segBar("week", PROGRESS_SEG)}<section class="twk" aria-label="This week" data-twk>${
      held ? slotsHtml() : skeletonHtml()
    }</section><div data-train-deeper-slot${held ? "" : " hidden"}></div>`;
  }

  /** A week's marks, in the look-ahead's own words ("Recovery week"); `kind` keeps one sort. */
  function marksHtml(ahead: import("../contracts/client-api.js").ClientPlanLookAhead | null, label: string, kind?: string): string {
    const view = CairnProgramWeekModel.programWeekModel(ahead);
    const group = view?.mode === "calendar" ? view.groups.find((g) => g.label === label) : null;
    return (group?.markers || [])
      .filter((m) => !kind || m.kind === kind)
      .map((m) => `<span class="pahead-mark is-${escAttr(m.kind.replace(/[^a-z_]/g, ""))}">${escHtml(m.word)}</span>`)
      .join("");
  }

  /** The run in a line or two: distance · zone · pace band, then its structure when it has parts. */
  function runHtml(run: NonNullable<TwkDetail["run"]> | null, fallback: string, titled = true): string {
    if (!run) return fallback ? `<div class="twk-run"><span class="twk-run-t">${escHtml(fallback)}</span></div>` : "";
    const M = CairnDayDetailModel;
    const zone = run.zone ? [run.zone.key, run.zone.label].filter(Boolean).join(" · ") : "";
    const meta = [M.distText(run.km, run.run_units), zone, M.paceText(run.pace, run.run_units)].filter(Boolean).join(" · ");
    const segs = M.runSegments(run);
    const structure =
      segs.length > 1
        ? segs.map((s) => (s.part === "main" && s.text ? s.text : [s.label, s.dist].filter(Boolean).join(" "))).join(" → ")
        : "";
    return `<div class="twk-run">
      ${titled ? `<span class="twk-run-t">${escHtml(String(run.label ?? "").replace(/\s+/g, " ").trim() || "Run")}</span>` : ""}
      ${meta ? `<span class="twk-run-m num">${escHtml(meta)}</span>` : ""}
      ${structure ? `<span class="twk-run-s">${escHtml(structure)}</span>` : ""}
      ${run.adjusted ? `<span class="twk-run-s">${escHtml(run.adjusted)}</span>` : ""}
    </div>`;
  }

  /** The movements behind one row, closed until asked; before the detail lands, its key lifts in the same height. */
  function movesHtml(rows: string[], lifts: string): string {
    if (!rows.length) return lifts ? `<p class="twk-lifts">${escHtml(lifts)}</p>` : "";
    const count = `${rows.length} movement${rows.length === 1 ? "" : "s"}`;
    return `<details class="twk-moves"><summary class="twk-moves-sum"><span>${count}</span><span class="twk-moves-go" aria-hidden="true">›</span></summary><ol class="twk-exs">${rows.join("")}</ol></details>`;
  }

  /** The finished day in one line, the way into History. */
  function doneHtml(words: string): string {
    return `<button class="twk-logged" type="button" data-twk-history><span class="twk-logged-t">${escHtml(words)} · logged <span aria-hidden="true">✓</span></span><span class="twk-logged-go">In your history ›</span></button>`;
  }

  /** Next week behind one row (stage word, lifts and runs), opening in place; "" when the look-ahead has none. */
  function nextWeekHtml(ahead: TwkAhead | null): string {
    const view = CairnProgramWeekModel.programWeekModel(ahead);
    const group = view?.mode === "calendar" ? view.groups.find((g) => g.label === "Next week") : null;
    if (!group?.rows.length) return "";
    const rows = group.rows.map((row) => CairnDayGlanceView.rowHtml(row.glance, { line: null })).join("");
    const count = (n: number, one: string) => (n ? `${n} ${one}${n === 1 ? "" : "s"}` : "");
    const words =
      [count(group.rows.filter((r) => r.glance.lift).length, "lift"), count(group.rows.filter((r) => r.glance.run).length, "run")]
        .filter(Boolean)
        .join(", ") || "rest";
    return `<details class="twk-nx"><summary class="twk-nx-sum"><span class="pahead-group-k lbl">Next week</span>${marksHtml(ahead, "Next week")}<span class="twk-nx-count">${words}</span><span class="twk-moves-go" aria-hidden="true">›</span></summary><ol class="pahead-days" aria-label="Next week, day by day">${rows}</ol></details>`;
  }

  Object.assign(globalThis, { CairnTrainWeekFrame: { frameHtml, slotsHtml, marksHtml, runHtml, movesHtml, doneHtml, nextWeekHtml } });
}
