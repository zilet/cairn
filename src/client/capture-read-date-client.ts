// @ts-check
// Week/date labels for quiet Capture reads.

// "Jun 9-15" -- the Monday-Sunday week containing the read's date. Empty when
// the date is missing/unparseable (then the masthead shows just "The week").
function captureReadWeekRangeLabel(iso: unknown): string {
  const s = String(iso || "").slice(0, 10);
  const [y, m, d] = s.split("-").map(Number);
  if (!y || !m || !d) return "";
  const dow = (new Date(y, m - 1, d).getDay() + 6) % 7; // 0 = Monday
  const at = (n: number): string => new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
  const mon = at(-dow);
  const sun = at(6 - dow);
  return mon.slice(5, 7) === sun.slice(5, 7)
    ? `${CairnFmt.date(mon, { fmt: { month: "short" } })} ${Number(mon.slice(8))}–${Number(sun.slice(8))}`
    : `${CairnFmt.date(mon, { year: false })} – ${CairnFmt.date(sun, { year: false })}`;
}

// The newest finished week has no read yet: say so, so an older one never passes for it.
function captureReadMissingWeekHtml(ins: CaptureInsight, deps: Pick<CaptureReadCardDeps, "escapeHtml" | "weekRangeLabel">): string {
  const range = ins.missing_week_start ? deps.weekRangeLabel(ins.missing_week_start) : "";
  return range ? `<p class="weekly-stale">${deps.escapeHtml(`No read for ${range} yet.`)}</p>` : "";
}

/** The newest weekly read as Horizon > Behind you leads with it; "" with none. */
function captureReadBehindWeekHtml(list: unknown): string {
  const ins = (Array.isArray(list) ? (list as CaptureInsight[]) : []).find((i) => i?.kind === "weekly_read");
  const text = String(ins?.text || "").trim();
  if (!ins || !text) return "";
  const range = captureReadWeekRangeLabel(ins.week_start || ins.created_at);
  const change = String(ins.next_step || "").trim();
  return `<section class="weekly-card well-accent well-accent-sage">
      <div class="weekly-head"><span class="weekly-kicker lbl">The week</span>${range ? `<span class="weekly-range">${escHtml(range)}</span>` : ""}</div>
      ${captureReadMissingWeekHtml(ins, { escapeHtml: escHtml, weekRangeLabel: captureReadWeekRangeLabel })}
      <p class="weekly-text">${escHtml(text)}</p>
      ${change ? `<div class="weekly-change well-accent-sm"><span class="weekly-change-lbl lbl">One change</span><p class="weekly-change-text">${escHtml(change)}</p></div>` : ""}
    </section>`;
}

const CAIRN_CAPTURE_READ_DATE: CaptureReadDateApi = {
  weekRangeLabel: captureReadWeekRangeLabel,
  missingWeekHtml: captureReadMissingWeekHtml,
  behindWeekHtml: captureReadBehindWeekHtml,
};

Object.assign(globalThis, { CairnCaptureReadDate: CAIRN_CAPTURE_READ_DATE });

if (typeof window !== "undefined") {
  Object.assign(window, { CairnCaptureReadDate: CAIRN_CAPTURE_READ_DATE });
}
