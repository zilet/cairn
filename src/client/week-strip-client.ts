// @ts-check
// The week strip, the view (docs/IA.md "Shared objects: Week"): the week as seven
// columns. The `shape` variant is Horizon's: each column a stone-coloured bar sized by
// the day's planned dose (the server's relative height, never a number), the lift's
// colour below the run's on a day that holds both; a done day solid and ticked, what is
// still ahead hollow in its stone's deep line, planned work a past day did not get dashed,
// what may still be called off is dashed in its own stone, a rest day a low stub, today outlined in dawn. What is dated over the days (a trip, an
// event of theirs) lies above them as a thin band wearing its name once (`spansHtml`). Each dated column is a real button whose label is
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

  type SegmentStatus = "done" | "key" | "missed" | "maybe" | "planned";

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
    if (day.maybe) return "maybe";
    if (day.key_open) return "key";
    return "planned";
  }

  function segmentMarkSvg(status: SegmentStatus): string {
    if (status === "done") {
      return `<svg class="wkshape-seg-svg" viewBox="0 0 18 18" width="100%" height="100%" preserveAspectRatio="none" aria-hidden="true"><rect width="18" height="18" fill="var(--c)"/></svg>`;
    }
    if (status === "missed") {
      return `<svg class="wkshape-seg-svg" viewBox="0 0 18 18" width="100%" height="100%" preserveAspectRatio="none" aria-hidden="true"><rect x="0.75" y="0.75" width="16.5" height="16.5" fill="none" stroke="var(--line-strong)" stroke-width="1.25" stroke-dasharray="3 2" vector-effect="non-scaling-stroke"/></svg>`;
    }
    // Planned, and it may be called off: the planned mark in its own stone, dashed like its band.
    if (status === "maybe") {
      return `<svg class="wkshape-seg-svg" viewBox="0 0 18 18" width="100%" height="100%" preserveAspectRatio="none" aria-hidden="true"><rect x="1" y="1" width="16" height="16" fill="none" stroke="var(--cd)" stroke-width="1.5" stroke-dasharray="4 3" vector-effect="non-scaling-stroke"/></svg>`;
    }
    return `<svg class="wkshape-seg-svg" viewBox="0 0 18 18" width="100%" height="100%" preserveAspectRatio="none" aria-hidden="true"><rect x="1" y="1" width="16" height="16" fill="none" stroke="var(--cd)" stroke-width="1.5" vector-effect="non-scaling-stroke"/></svg>`;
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

  /** A column and a letter of a band's name on a phone, in px: enough to tell whether the name fits. */
  const SPAN_COL_PX = 51;
  const SPAN_CHAR_PX = 6;
  const SPAN_PAD_PX = 18;

  /**
   * Where a band's name stands: inside it when it fits; else beside it, where the days next
   * to it leave the room; else inside, cut short (the days' labels say it whole).
   */
  function spanSide(span: ClientWeekSpan, name: string): "in" | "after" | "before" {
    const need = name.length * SPAN_CHAR_PX + SPAN_PAD_PX;
    if (need <= (span.to - span.from + 1) * SPAN_COL_PX) return "in";
    if (need <= (6 - span.to) * SPAN_COL_PX) return "after";
    if (need <= span.from * SPAN_COL_PX) return "before";
    return "in";
  }

  /**
   * The bands over a week: one lane each, over its own columns, its name said once. The
   * columns' labels already say it, so a trip's band is a picture; something they plan to do
   * is a button that opens it, dashed while it may be called off.
   */
  function spansHtml(spans: ReadonlyArray<ClientWeekSpan>): string {
    if (!spans.length) return "";
    const rows = spans.map((s) => {
      // U+FE0E keeps the plane a line glyph, never a colour emoji.
      const name = `${s.kind === "trip" ? "✈\uFE0E " : ""}${s.label}`;
      const side = spanSide(s, name);
      const cls = ["wkshape-span", s.before ? "is-from-before" : "", s.after ? "is-going-on" : "", s.activity ? "is-activity" : "", s.activity && !s.activity.firm ? "is-maybe" : "", `is-name-${side}`]
        .filter(Boolean)
        .join(" ");
      if (s.activity)
        return `<button type="button" class="${cls}" style="--a:${s.from + 1};--b:${s.to + 2}" data-planned-open="${escAttr(s.activity.id)}" aria-label="${escAttr([s.label, s.when, "open"].filter(Boolean).join(". "))}" aria-haspopup="dialog"><span class="wkshape-span-bar"></span><span class="wkshape-span-t">${escHtml(name)}</span></button>`;
      return `<div class="${cls}" aria-hidden="true" style="--a:${s.from + 1};--b:${s.to + 2}"><span class="wkshape-span-bar"></span><span class="wkshape-span-t">${escHtml(name)}</span></div>`;
    });
    return `<div class="wkshape-spans">${rows.join("")}</div>`;
  }

  const CAIRN_WEEK_STRIP = { shapeHtml, spansHtml };

  Object.assign(globalThis, { CairnWeekStrip: CAIRN_WEEK_STRIP });
}
