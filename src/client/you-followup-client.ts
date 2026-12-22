// @ts-check
// "Follow-up on your data" on the You landing: the latest result, the DEXA trend and the
// active guidance, each an optional card that leaves its slot empty when there is nothing
// to say. LAZY (the health-arrival bundle, whose result and DEXA renderers it uses):
// you-screen.ts paints the empty slots and mounts this through withBundle. Every read
// keeps its own path; the landing's fan-in (GET /you-health?leaf=landing) answers them.
{
  type DexaCompare = import("../contracts/health-records.js").ClientDexaCompareRead;
  type FollowupDeps = Parameters<typeof CairnYouFollowup.mount>[1];

  async function mountDexaFollowup(
    host: HTMLElement,
    resultSlot: HTMLElement | null,
    arrivalDone: Promise<number | null>,
    deps: FollowupDeps
  ): Promise<void> {
    if (typeof api !== "function" || typeof dexaCompareHtml !== "function") return;
    try {
      const [dexa, shownId] = await Promise.all([api("/health-docs/dexa-compare") as Promise<DexaCompare | null>, arrivalDone]);
      if (!host.isConnected || !dexa?.available || !dexa.previous || !dexa.latest) return;
      // The result above already is this scan (whole, or folded to its row).
      if (shownId === dexa.latest.id) {
        host.replaceChildren();
        return;
      }
      if (isOldResult(dexa.latest.processedOn || dexa.latest.date)) {
        host.innerHTML = oldResultRowHtml({ id: dexa.latest.id, label: "DEXA", date: dexa.latest.date, previousDate: dexa.previous.date });
        foldRow(host, deps);
        return;
      }
      host.innerHTML = `<article class="health-arrival you-dexa-card">
        ${dexaCompareHtml(dexa, { heading: "Body composition trend" })}
        <div class="health-arrival-actions">
          <button type="button" class="linkbtn" data-you-dexa-body>Body composition</button>
          <button type="button" class="linkbtn" data-you-dexa-doc="${escAttr(dexa.latest.id)}">Open scan</button>
        </div>
      </article>`;
      host.querySelector<HTMLButtonElement>("[data-you-dexa-body]")?.addEventListener("click", () => {
        deps.openRow("stand", "body");
      });
      host.querySelector<HTMLButtonElement>("[data-you-dexa-doc]")?.addEventListener("click", (e) => {
        const id = Number((e.currentTarget as HTMLButtonElement).dataset.youDexaDoc);
        deps.openRecords(Number.isSafeInteger(id) ? id : null);
      });
    } catch {
      /* optional follow-up card */
    }
  }

  /** A folded result's row moves to the top of Your data and opens its record. */
  function foldRow(host: HTMLElement, deps: FollowupDeps): void {
    const row = host.querySelector<HTMLButtonElement>(".you-old-result");
    if (!row) return;
    row.onclick = () => deps.openRecords(Number(row.dataset.resultRecord));
    deps.placeRow?.(row);
  }

  /** The latest result; its document id when one is shown, however it is drawn. */
  async function mountLatest(host: HTMLElement, deps: FollowupDeps): Promise<number | null> {
    await mountHealthArrival(host, false);
    const shown = host.querySelector<HTMLElement>(".you-old-result, [aria-labelledby^='healthResultTitle-']");
    const id = Number(shown?.dataset.resultRecord || shown?.getAttribute("aria-labelledby")?.replace("healthResultTitle-", ""));
    foldRow(host, deps);
    return Number.isSafeInteger(id) && id > 0 ? id : null;
  }

  async function mountDirectiveFollowup(host: HTMLElement, deps: FollowupDeps): Promise<void> {
    if (typeof api !== "function") return;
    try {
      const res = (await api("/directives")) as { directives?: Array<Record<string, unknown>> } | null;
      if (!host.isConnected) return;
      const active = (res?.directives || []).filter((d) => !d.status || d.status === "active");
      if (!active.length) {
        host.replaceChildren();
        return;
      }
      const items = active
        .slice(0, 3)
        .map(
          (d) =>
            `<li><strong>${escHtml(String(d.domain || "watch"))}</strong> ${escHtml(String(d.directive || ""))}</li>`
        )
        .join("");
      const extra = active.length > 3 ? `<p class="health-arrival-more">+ ${active.length - 3} more active</p>` : "";
      host.innerHTML = `<article class="health-arrival you-directives-card">
        <div class="lbl">Active guidance</div>
        <ul>${items}</ul>
        ${extra}
        <div class="health-arrival-actions">
          <button type="button" class="linkbtn" data-you-directives>Directive ledger</button>
        </div>
      </article>`;
      host.querySelector<HTMLButtonElement>("[data-you-directives]")?.addEventListener("click", () => {
        deps.openRow("stand", "connections");
      });
    } catch {
      /* optional ledger summary */
    }
  }

  function mount(root: HTMLElement, deps: FollowupDeps): void {
    if (!root.isConnected) return;
    const resultSlot = root.querySelector<HTMLElement>("#youResultSlot");
    const arrivalDone = resultSlot ? mountLatest(resultSlot, deps) : Promise.resolve(null);
    const dexaSlot = root.querySelector<HTMLElement>("#youDexaSlot");
    if (dexaSlot) void mountDexaFollowup(dexaSlot, resultSlot, arrivalDone, deps);
    const directiveSlot = root.querySelector<HTMLElement>("#youDirectiveSlot");
    if (directiveSlot) void mountDirectiveFollowup(directiveSlot, deps);
  }

  const CAIRN_YOU_FOLLOWUP = { mount };

  Object.assign(globalThis, { CairnYouFollowup: CAIRN_YOU_FOLLOWUP });
}
