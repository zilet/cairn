// @ts-check
// ---------- Train: the big lifts, at the top of This week ----------
// One tile a lift off `big_lifts` on GET /api/muscle-trajectory: the server picks the
// lifts, their order, their state and their words; this only lays them out. The last
// read is kept on the device so the next open holds the block's height while it loads.
// LAZY ("train" bundle). Server text goes through escHtml/escAttr.
{
  type Lift = import("../contracts/client-api.js").ClientBigLift;
  const SAVED = "cairn.biglifts.v1";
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
    const unit = value === null ? "" : !reps ? units : help ? `reps with ${help} ${units} of help` : "reps at bodyweight";
    const about = soft ? `<span class="bl-a" aria-hidden="true">~</span><span class="sr-only">about </span>` : "";
    // Another way of doing it, or past the range the number can be off by.
    const best = !early && s.best && (s.best.variant_key !== s.variant_key || (now && s.best.est > now.high));
    return `<button type="button" class="bl-t${soft ? " is-soft" : ""}${off ? " is-off" : ""}" data-lift="${escAttr(exercise)}">
      <span class="bl-k">${escHtml(exercise.replace(/^((barbell|standing|conventional) )+/i, ""))}</span>
      <span class="bl-v">${about}<span class="bl-n">${value ?? "—"}</span> ${line(unit, reps ? "bl-u bl-r" : "bl-u")}</span>
      ${line(early ? "A few more sessions" : off ? "Not on your week right now" : s.words.direction)}${best ? line(s.words.best) : ""}${
        goal ? line(`Goal ${CairnFmt.weight(goal.target, undefined, true)}`, "bl-l bl-g") : ""
      }
    </button>`;
  }

  /** The tiles; one is no picture of anyone's strength. */
  function html(lifts: Lift[] | null | undefined): string {
    return lifts && lifts.length > 1 ? lifts.map(tile).join("") : "";
  }

  function saved(): string {
    try {
      return html(JSON.parse(localStorage.getItem(SAVED) || "null") as Lift[] | null);
    } catch {
      return "";
    }
  }

  /** The block before its read: the last visit's tiles holding their height, unseen. */
  function slot(): string {
    const held = saved();
    return `<div class="twk-big is-wait" role="group" aria-label="Big lifts" data-twk-big${held ? "" : " hidden"}>${held}</div>`;
  }

  /** The read has landed (or failed: {}). */
  function paint(root: ParentNode, read: BigLiftsRead): void {
    const el = root.querySelector<HTMLElement>("[data-twk-big]");
    if (!el) return;
    if (read.big_lifts)
      try {
        localStorage.setItem(SAVED, JSON.stringify(read.big_lifts));
      } catch {}
    const next = html(read.big_lifts);
    el.classList.toggle("is-wait", false);
    if (el.innerHTML !== next) el.innerHTML = next;
    el.toggleAttribute("hidden", !next);
    // A tap on a tile opens that lift's sheet.
    el.onclick = (event) => {
      const hit = (event.target as Element).closest<HTMLElement>("[data-lift]");
      if (hit) openExerciseDetail(hit.dataset.lift || "", hit);
    };
  }

  Object.assign(globalThis, { CairnTrainBigLifts: { html, slot, paint, peek, load } });
}
