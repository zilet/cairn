// @ts-check
// ---------- Train: the big lifts, at the top of This week ----------
// One tile a lift off `big_lifts` on GET /api/muscle-trajectory: the server picks the
// lifts, their order, their state and their words; this only lays them out. Nothing is
// reserved while it loads: its saved read and the week's are retired and land together.
// LAZY ("train" bundle). Server text goes through escHtml/escAttr.
{
  type Lift = import("../contracts/client-api.js").ClientBigLift;
  // Under "progress:1rm:", so whatever retires a lift's trend retires its tile.
  const KEY = "progress:1rm:#big";

  const asRead = (value: unknown): BigLiftsRead | null => (value && typeof value === "object" ? (value as BigLiftsRead) : null);
  const peek = (): BigLiftsRead | null => asRead(peekCached(KEY)?.data);
  /** Read into the caller's reads and say so; a failed read keeps what it had, else {}. */
  function load(into: { big: BigLiftsRead | null }, landed: () => unknown): Promise<void> {
    const put = (value: unknown): void => {
      into.big = asRead(value) || into.big || {};
      landed();
    };
    return cachedApi<string>("/muscle-trajectory", { key: KEY }).then(put, () => put(null));
  }


  const line = (text: string, cls = "bl-l"): string => (text ? `<span class="${cls}">${escHtml(text)}</span>` : "");

  function tile(lift: Lift): string {
    const { exercise, state, reps, goal, strength: s } = lift;
    const now = s.now;
    const off = state === "off_plan";
    const early = state === "too_early";
    const soft = !early && (state === "new_variant" || now?.confidence === "rough" || now?.confidence === "stale");
    const value = early ? null : reps ? String(reps.now) : now ? CairnFmt.est(now.est, true) : null;
    const units = CairnFmt.units().weight;
    // Help to the half unit, as the server's words say it.
    const help = reps && reps.weight < 0 ? Math.round(2 * Number(CairnFmt.weight(-reps.weight, units, true))) / 2 : 0;
    const unit = value === null ? "" : reps ? "reps" : units;
    const about = soft ? `<span class="bl-a" aria-hidden="true">~</span><span class="sr-only">about </span>` : "";
    // Two lines at most. The second: what reps are counted at, else the goal, else a best that says
    // something (another way of doing it, or past the range) and fits its line; it is in the sheet.
    const best =
      !early && s.best && s.words.best.length <= 26 && (s.best.variant_key !== s.variant_key || (now && s.best.est > now.high));
    const second = reps
      ? help ? `with ${help} ${units} of help` : "at bodyweight"
      : goal ? `Goal ${CairnFmt.weight(goal.target, undefined, true)}` : best ? s.words.best.replace(/\.$/, "") : "";
    return `<button type="button" class="bl-t${soft ? " is-soft" : ""}${off ? " is-off" : ""}" data-lift="${escAttr(exercise)}">
      <span class="bl-k">${escHtml(exercise.replace(/^((barbell|standing|conventional) )+/i, ""))}</span>
      <span class="bl-v">${about}<span class="bl-n">${value ?? "—"}</span> ${line(unit, "bl-u")}</span>
      ${line(early ? "A few more sessions" : off ? "Not on your week right now" : s.words.short)}${line(second)}
    </button>`;
  }

  /** A line saying what the numbers are, over the tiles; one tile is no picture of anyone's strength. */
  function html(lifts: Lift[] | null | undefined): string {
    if (!lifts || lifts.length < 2) return "";
    const reps = lifts.filter((lift) => lift.reps).length;
    const what = !reps ? " · estimated max" : reps === lifts.length ? " · reps" : "";
    return `<span class="pahead-group-k lbl">Big lifts${what}</span><div class="bl-grid">${lifts.map(tile).join("")}</div>`;
  }

  /** The read has landed (or failed: {}). */
  function paint(root: ParentNode, read: BigLiftsRead): void {
    const el = root.querySelector<HTMLElement>("[data-twk-big]");
    if (!el) return;
    const next = html(read.big_lifts);
    if (el.innerHTML !== next) el.innerHTML = next;
    el.toggleAttribute("hidden", !next);
    // A tap on a tile opens that lift's sheet.
    el.onclick = (event) => {
      const hit = (event.target as Element).closest<HTMLElement>("[data-lift]");
      if (hit) openExerciseDetail(hit.dataset.lift || "", hit);
    };
  }

  Object.assign(globalThis, { CairnTrainBigLifts: { html, paint, peek, load } });
}
