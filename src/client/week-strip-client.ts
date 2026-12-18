// @ts-check
// The week strip, the view (docs/IA.md "Shared objects: Week"): the week as seven
// columns. The `shape` variant is Horizon's: each column a stone-coloured bar sized by
// the day's planned dose (the server's relative height, never a number), the lift's
// colour below the run's on a day that holds both; a done day solid and ticked, a key
// session still ahead hollow, planned work a past day did not get dashed, a rest day a
// low stub, today outlined in dawn. Each dated column is a real button whose label is
// the day in words with its dose WORD; tapping it peeks the day (the controller asks
// CairnDrill). A day with no date (a week in plan order) is a still picture.
//
// Deterministic strings over CairnWeekModel's columns: every word escaped, the bar's
// height a data-only custom property, no colour written here.
//
// LAZY ("calendar" bundle).
{
  type ShapeOpts = {
    /** The date whose peek is open (its button reads expanded). */
    selected?: string | null;
    /** The id of the region a column's peek opens into. */
    controls?: string;
    /** The list's accessible name. */
    label?: string;
    /** Day glances carrying per-activity status (used for two-activity partial states). */
    glances?: ReadonlyArray<ClientDayGlance>;
  };

  type SegmentStatus = "done" | "key" | "missed" | "planned";

  function glanceFor(day: ClientWeekShapeDay, index: number, opts: ShapeOpts): ClientDayGlance | null {
    if (!day.date || !Array.isArray(opts.glances)) return null;
    const byDate = opts.glances.find((g) => g && g.date === day.date);
    if (byDate) return byDate;
    const atIndex = opts.glances[index];
    return atIndex && atIndex.date === day.date ? atIndex : null;
  }

  function segmentStatus(
    day: ClientWeekShapeDay,
    stone: "strength" | "endurance",
    glance: ClientDayGlance | null,
  ): SegmentStatus {
    const state = stone === "strength" ? glance?.lift?.state : glance?.run?.state;
    if (day.done || state === "done") return "done";
    if (state === "open" || day.missed) return "missed";
    if (day.key_open) return "key";
    return "planned";
  }

  function segmentMarkSvg(status: SegmentStatus): string {
    if (status === "done") {
      return `<svg class="wkshape-seg-svg" viewBox="0 0 18 18" width="100%" height="100%" preserveAspectRatio="none" aria-hidden="true"><rect width="18" height="18" fill="var(--c)"/></svg>`;
    }
    if (status === "key") {
      return `<svg class="wkshape-seg-svg" viewBox="0 0 18 18" width="100%" height="100%" preserveAspectRatio="none" aria-hidden="true"><rect x="1" y="1" width="16" height="16" fill="none" stroke="var(--cd)" stroke-width="1.5" vector-effect="non-scaling-stroke"/></svg>`;
    }
    if (status === "missed") {
      return `<svg class="wkshape-seg-svg" viewBox="0 0 18 18" width="100%" height="100%" preserveAspectRatio="none" aria-hidden="true"><rect x="0.75" y="0.75" width="16.5" height="16.5" fill="none" stroke="var(--line-strong)" stroke-width="1.25" stroke-dasharray="3 2" vector-effect="non-scaling-stroke"/></svg>`;
    }
    return `<svg class="wkshape-seg-svg" viewBox="0 0 18 18" width="100%" height="100%" preserveAspectRatio="none" aria-hidden="true"><rect x="0.75" y="0.75" width="16.5" height="16.5" fill="none" stroke="var(--cd)" stroke-width="1" stroke-dasharray="3 2" vector-effect="non-scaling-stroke"/></svg>`;
  }

  function barHtml(day: ClientWeekShapeDay, glance: ClientDayGlance | null): { html: string; partialDone: boolean } {
    const h = Math.round(day.height * 100) / 100;
    let doneCount = 0;
    const segs = day.stones.length
      ? day.stones
          .map((stone) => {
            const status = segmentStatus(day, stone, glance);
            if (status === "done") doneCount += 1;
            const extraCls = status === "done" && !day.done ? " is-done" : "";
            return `<span class="wkshape-seg stone-${stone}${extraCls}" data-seg-status="${status}">${segmentMarkSvg(status)}</span>`;
          })
          .join("")
      : `<span class="wkshape-seg is-rest"></span>`;
    const partialDone = !day.done && day.stones.length > 1 && doneCount > 0 && doneCount < day.stones.length;
    return {
      html: `<span class="wkshape-well"><span class="wkshape-bar" style="--h:${escAttr(String(h))}">${segs}</span></span>`,
      partialDone,
    };
  }

  function cellAria(day: ClientWeekShapeDay, glance: ClientDayGlance | null, partialDone: boolean): string {
    if (!partialDone || !glance) return day.aria;
    const wordOf = (state: ClientDayGlance["lift"] | ClientDayGlance["run"], name: string) => {
      if (!state) return "";
      const mark = state.state === "done" ? "done" : state.state === "open" ? "still open" : "planned";
      return `${name} ${mark}`;
    };
    const detail = [
      glance.lift ? wordOf(glance.lift, glance.lift.name) : "",
      glance.run ? wordOf(glance.run, glance.run.label) : "",
    ]
      .filter(Boolean)
      .join(", ");
    return detail ? `${day.aria}. ${detail}` : day.aria;
  }

  function cellHtml(day: ClientWeekShapeDay, index: number, opts: ShapeOpts): string {
    const glance = glanceFor(day, index, opts);
    const bar = barHtml(day, glance);
    const cls = [
      "wkshape-day",
      day.today ? "is-today" : "",
      day.done ? "is-done" : "",
      bar.partialDone ? "is-partial" : "",
      day.rest ? "is-rest" : "",
      day.key_open ? "is-key" : "",
      day.missed ? "is-missed" : "",
      day.date ? "" : "is-static",
    ]
      .filter(Boolean)
      .join(" ");
    const tick = day.done
      ? `<span class="wkshape-tick">✓</span>`
      : bar.partialDone
        ? `<span class="wkshape-tick is-partial">◐</span>`
        : "";
    const aria = cellAria(day, glance, bar.partialDone);
    const inner = `<span class="wkshape-dow">${escHtml(day.weekday)}</span>
      ${bar.html}
      <span class="wkshape-num">${escHtml(day.num)}${tick}</span>
      <span class="wkshape-tag stone-${day.tag_stone === "endurance" ? "endurance" : "strength"}">${escHtml(day.tag)}</span>`;
    if (!day.date) {
      return `<li class="wkshape-cell"><div class="${cls}" role="img" aria-label="${escAttr(aria)}"><span class="wkshape-face" aria-hidden="true">${inner}</span></div></li>`;
    }
    const open = opts.selected === day.date;
    const controls = opts.controls ? ` aria-controls="${escAttr(opts.controls)}"` : "";
    return `<li class="wkshape-cell"><button type="button" class="${cls}" data-week-day="${escAttr(day.date)}" aria-expanded="${open ? "true" : "false"}"${controls} aria-label="${escAttr(aria)}"${day.today ? ` aria-current="date"` : ""}><span class="wkshape-face" aria-hidden="true">${inner}</span></button></li>`;
  }

  /** The week's shape: seven columns (fewer in plan order); "" with no days. */
  function shapeHtml(days: ReadonlyArray<ClientWeekShapeDay>, opts: ShapeOpts = {}): string {
    if (!days.length) return "";
    const label = opts.label || "This week's shape, day by day";
    return `<ol class="wkshape" aria-label="${escAttr(label)}">${days.map((d, i) => cellHtml(d, i, opts)).join("")}</ol>`;
  }

  const CAIRN_WEEK_STRIP = { shapeHtml };

  Object.assign(globalThis, { CairnWeekStrip: CAIRN_WEEK_STRIP });
}
