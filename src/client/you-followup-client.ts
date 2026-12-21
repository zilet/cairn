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
    arrivalDone: Promise<void>,
    deps: FollowupDeps
  ): Promise<void> {
    if (typeof api !== "function" || typeof dexaCompareHtml !== "function") return;
    try {
      const [dexa] = await Promise.all([api("/health-docs/dexa-compare") as Promise<DexaCompare | null>, arrivalDone]);
      if (!host.isConnected || !dexa?.available || !dexa.previous || !dexa.latest) return;
      if (resultSlot?.querySelector(`[aria-labelledby="healthResultTitle-${dexa.latest.id}"]`)) {
        host.replaceChildren();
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
    const arrivalDone = resultSlot ? mountHealthArrival(resultSlot, false) : Promise.resolve();
    const dexaSlot = root.querySelector<HTMLElement>("#youDexaSlot");
    if (dexaSlot) void mountDexaFollowup(dexaSlot, resultSlot, arrivalDone, deps);
    const directiveSlot = root.querySelector<HTMLElement>("#youDirectiveSlot");
    if (directiveSlot) void mountDirectiveFollowup(directiveSlot, deps);
  }

  const CAIRN_YOU_FOLLOWUP = { mount };

  Object.assign(globalThis, { CairnYouFollowup: CAIRN_YOU_FOLLOWUP });
}
