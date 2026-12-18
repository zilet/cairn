// @ts-check
// The You home (/app/you, and /app/you/stone?id=<key>): the whole cairn, follow-up
// on your data, Your data, then Health, About you and Settings.
//
// - Leads with one voice line, obvious search + quick "+ Add" import, and a prominent
//   source callout only when a connected source needs attention.
// - Then the full six-stone cairn-stack (#cairnStackSlot) off GET /api/today/stones,
//   above follow-up of own data (recent arrival, DEXA trend, directive ledger) and
//   "Your data" (#youDataSlot, GET /api/health/data-coverage), then three quiet groups.
// - A stone opens its detail (stone-detail-*.ts): its read, then the places that
//   part of the picture already lives. The decade view is reached from Heart's.
//
// This file is in an EAGER bundle (02), so You paints as fast as Today and never
// waits on the lazy me-health bundle: Health and About you load it on the tap that
// needs it (render-dispatch awaits ensureBundle for the stand and me views), and
// nothing here touches that bundle's globals.

type YouLandingView = "stand" | "me" | "settings";
type YouLandingRow = {
  view: YouLandingView;
  section: string | null;
  title: string;
  sub: string;
};
type YouLandingGroup = { key: string; title: string; rows: readonly YouLandingRow[] };

{
  type RouteSection = import("../contracts/client.js").ClientRoute["section"];
  type DexaCompare = import("../contracts/health-records.js").ClientDexaCompareRead;

  const YOU_LANDING_GROUPS: readonly YouLandingGroup[] = [
    {
      key: "health",
      title: "Health",
      rows: [
        {
          view: "stand",
          section: null,
          title: "Health: where you stand",
          sub: "Your markers, what they connect to, and what to do next",
        },
        { view: "stand", section: "markers", title: "Markers", sub: "Every result, searchable, out of range first" },
        { view: "stand", section: "share", title: "Doctor packet", sub: "Your labs in clinical order, ready for a visit" },
        { view: "stand", section: "checkup", title: "Checkup", sub: "What is worth re-checking, and when" },
      ],
    },
    {
      key: "about",
      title: "About you",
      rows: [
        { view: "me", section: "profile", title: "Profile", sub: "About you, goals, discipline & bodyweight" },
        { view: "me", section: "life", title: "Life", sub: "Trips, injuries & events on your timeline" },
        { view: "me", section: "family", title: "Family", sub: "The people your coach plans around" },
        { view: "me", section: "memory", title: "Memory", sub: "What Cairn remembers about you" },
      ],
    },
    {
      key: "settings",
      title: "Settings",
      rows: [
        { view: "settings", section: "automation", title: "Automation", sub: "How much the team does on its own" },
        { view: "settings", section: "data", title: "Data", sub: "Export, backup and this app" },
        { view: "settings", section: "agents", title: "Agents", sub: "The coaching agents and their order" },
        { view: "settings", section: "devices", title: "Devices", sub: "Pair your phone, passkeys" },
        { view: "settings", section: "system", title: "System", sub: "Updates and diagnostics" },
      ],
    },
  ];

  function youLandingHtml(groups: readonly YouLandingGroup[] = YOU_LANDING_GROUPS): string {
    return groups
      .map(
        (group, groupIndex) =>
          `<section class="you-group reveal" style="--i:${groupIndex + 1}" aria-labelledby="youGroup-${escAttr(group.key)}">
        <h2 class="lbl you-group-h" id="youGroup-${escAttr(group.key)}">${escHtml(group.title)}</h2>
        <div class="set-you you-list">${group.rows
          .map(
            (row) =>
              `<button class="set-you-card you-row" type="button" data-you-view="${escAttr(row.view)}" data-you-section="${escAttr(row.section || "")}">
            <span class="you-row-text"><span class="set-you-t">${escHtml(row.title)}</span><span class="set-you-s">${escHtml(row.sub)}</span></span>
            <span class="set-you-arw chev" aria-hidden="true">›</span>
          </button>`
          )
          .join("")}</div>
      </section>`
      )
      .join("");
  }

  function openYouRow(viewName: string, section: string): void {
    if (viewName === "stand") {
      state.standSeg = (section || null) as ClientStandSection | null;
      state.standDomain = null;
      activateTab("stand");
    } else if (viewName === "me") {
      state.meSeg = (section || "profile") as ClientMeSection;
      activateTab("me");
    } else if (viewName === "settings") {
      if (section) state.setSeg = section as ClientSettingsSection;
      activateTab("settings");
    }
  }

  function youHrefFor(target: ClientYouTarget): string | null {
    const routes = typeof routeApi === "function" ? routeApi() : null;
    return routes
      ? routes.routeToUrl({ tab: target.tab, section: target.section as RouteSection, id: target.id || null })
      : null;
  }

  function readDeps(): ClientYouReadDeps {
    return {
      date: localISO(),
      peek: (key) => peekCached<ClientStonesRead>(key),
      load: (path, options) => cachedApi(path as `/today/stones?date=${string}`, options),
      reducedMotion: () => reducedMotion(),
      hrefFor: youHrefFor,
    };
  }

  function openStone(key: string): void {
    state.youSeg = "stone";
    state.youStone = key;
    activateTab("you");
  }

  function backToLanding(): void {
    state.youSeg = null;
    state.youStone = null;
    activateTab("you");
  }

  function openStoneHome(target: ClientYouTarget): void {
    state.youSeg = null;
    state.youStone = null;
    const tab = applyRouteState({
      tab: target.tab,
      section: target.section as RouteSection,
      healthSection: null,
      date: null,
      id: target.id || null,
      session: null,
      jump: null,
    });
    activateTab(tab);
  }

  let teardown: (() => void) | null = null;
  let dataTeardown: (() => void) | null = null;

  function openRecords(docId: number | null, add: ClientAppState["pendingRecordsAdd"] = null): void {
    state.standSeg = "records";
    state.standDomain = null;
    state.pendingHealthDocId = docId == null ? null : String(docId);
    state.pendingRecordsAdd = add;
    activateTab("stand");
  }

  function openSources(): void {
    state.setSeg = "sources";
    activateTab("settings");
  }

  function openDataRow(row: ClientDataCoverageRow): void {
    if (row.opens === "records") openRecords(row.state === "absent" ? null : row.doc_id, row.state === "absent" ? {} : null);
    else if (row.opens === "sources") openSources();
    else if (row.opens === "measurements") openStoneHome({ tab: "progress", section: "measurements" });
    else openStoneHome({ tab: "stand", section: "body" });
  }

  function dataDeps(): ClientYouDataDeps {
    return {
      peek: (key) => peekCached<ClientDataCoverageRead>(key),
      load: (path, options) => cachedApi(path, options),
      relTime: (iso) => (typeof relTime === "function" ? relTime(iso) : ""),
      openRow: openDataRow,
      openGap: (gap) => {
        if (gap.action === "sources") openSources();
        else openStoneHome({ tab: "stand", section: "checkup" });
      },
      addFiles: (files) => openRecords(null, { files }),
      addPaste: () => openRecords(null, { paste: true }),
      openSources,
    };
  }

  function renderStoneDetail(stone: string): void {
    view.innerHTML = `<div class="you-stone" id="stoneDetailSlot"></div>`;
    const host = view.querySelector("#stoneDetailSlot");
    if (!host) return;
    teardown = CairnStoneDetailController.mount(host, {
      ...readDeps(),
      stone,
      navigate: openStoneHome,
      back: backToLanding,
      setTitle: (name) => {
        headerTitle.textContent = name;
      },
    });
  }

  let searchFocusAt = 0;
  function takeSearchFocus(): boolean {
    const fresh = searchFocusAt > 0 && Date.now() - searchFocusAt < 5000;
    searchFocusAt = 0;
    return fresh;
  }

  async function mountSourceAttention(host: HTMLElement): Promise<void> {
    if (typeof cachedApi !== "function" || typeof CairnYouData === "undefined") return;
    try {
      const read = (await cachedApi(CairnYouData.PATH, { key: CairnYouData.KEY })) as ClientDataCoverageRead | null;
      if (!host.isConnected) return;
      const quiet = (read?.rows || []).filter((r) => r && r.quiet);
      if (!quiet.length) {
        host.replaceChildren();
        return;
      }
      host.innerHTML = quiet
        .map(
          (row) => `<div class="you-attention-card" role="status">
          <div class="you-attention-copy">
            <strong>${escHtml(row.label)} needs attention</strong>
            <span>${escHtml(row.holds)}${row.date_words ? ` · last updated ${escHtml(row.date_words)}` : ""}</span>
          </div>
          <button type="button" class="linkbtn" data-you-attention="${escAttr(row.key)}">Check source</button>
        </div>`
        )
        .join("");
      host.querySelectorAll<HTMLButtonElement>("[data-you-attention]").forEach((btn) => {
        btn.onclick = () => {
          const match = quiet.find((r) => r.key === btn.dataset.youAttention);
          if (match) openDataRow(match);
        };
      });
    } catch {
      /* optional callout; Your data handles offline state */
    }
  }

  async function mountDexaFollowup(host: HTMLElement, resultSlot: HTMLElement | null, arrivalDone: Promise<void> = Promise.resolve()): Promise<void> {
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
        openYouRow("stand", "body");
      });
      host.querySelector<HTMLButtonElement>("[data-you-dexa-doc]")?.addEventListener("click", (e) => {
        const id = Number((e.currentTarget as HTMLButtonElement).dataset.youDexaDoc);
        openRecords(Number.isSafeInteger(id) ? id : null);
      });
    } catch {
      /* optional follow-up card */
    }
  }

  async function mountDirectiveFollowup(host: HTMLElement): Promise<void> {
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
        openYouRow("stand", "connections");
      });
    } catch {
      /* optional ledger summary */
    }
  }

  function renderLanding(): void {
    view.innerHTML = `<div class="you-landing">
      <div class="you-lede reveal"><p class="voice voice-sm you-voice">Six parts of you, read together.</p>
        <div class="you-lede-bar">
          <button class="you-search" type="button" data-you-view="stand" data-you-section="markers"><span class="you-search-glyph" aria-hidden="true"></span>Search markers, records, notes…</button>
          <button class="you-data-add you-quick-add" type="button" data-you-quick-add aria-haspopup="dialog"><span aria-hidden="true">+</span> Add</button>
        </div>
      </div>
      <div class="you-attention" id="youAttentionSlot"></div>
      <div class="you-cairn" id="cairnStackSlot"></div>
      <section class="you-followup reveal" id="youFollowupSlot" aria-label="Follow-up on your data">
        <div id="youResultSlot"></div>
        <div id="youDexaSlot"></div>
        <div id="youDirectiveSlot"></div>
      </section>
      <section class="you-data reveal" id="youDataSlot" aria-labelledby="youDataH"></section>
      ${youLandingHtml()}
    </div>`;
    view
      .querySelectorAll<HTMLElement>("[data-you-view]")
      .forEach((button) =>
        button.addEventListener("click", () =>
          openYouRow(button.dataset.youView || "", button.dataset.youSection || "")
        )
      );
    view.querySelector<HTMLButtonElement>("[data-you-quick-add]")?.addEventListener("click", () => {
      if (typeof CairnYouDataController !== "undefined") CairnYouDataController.openAddSheet(dataDeps());
      else openRecords(null, {});
    });
    if (takeSearchFocus()) view.querySelector<HTMLElement>(".you-search")?.focus({ preventScroll: true });

    const attentionSlot = view.querySelector<HTMLElement>("#youAttentionSlot");
    if (attentionSlot) void mountSourceAttention(attentionSlot);

    const slot = view.querySelector("#cairnStackSlot");
    if (slot) teardown = CairnStackController.mount(slot, { ...readDeps(), openStone });

    const resultSlot = view.querySelector<HTMLElement>("#youResultSlot");
    const arrivalDone = resultSlot && typeof mountHealthArrival === "function" ? mountHealthArrival(resultSlot, false) : Promise.resolve();
    const dexaSlot = view.querySelector<HTMLElement>("#youDexaSlot");
    if (dexaSlot) void mountDexaFollowup(dexaSlot, resultSlot, arrivalDone);
    const directiveSlot = view.querySelector<HTMLElement>("#youDirectiveSlot");
    if (directiveSlot) void mountDirectiveFollowup(directiveSlot);

    const dataSlot = view.querySelector("#youDataSlot");
    if (dataSlot && typeof CairnYouDataController !== "undefined") {
      dataTeardown = CairnYouDataController.mount(dataSlot, dataDeps());
    }
  }

  function renderYou(): void {
    headerTitle.textContent = "You";
    teardown?.();
    teardown = null;
    dataTeardown?.();
    dataTeardown = null;
    const stone = state.youSeg === "stone" ? state.youStone : null;
    if (stone && CairnStoneDetailModel.isStone(stone)) {
      renderStoneDetail(stone);
      return;
    }
    if (state.youSeg || state.youStone) {
      state.youSeg = null;
      state.youStone = null;
      if (typeof syncRouteFromState === "function") syncRouteFromState("replace");
    }
    renderLanding();
  }

  if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
    document.addEventListener(
      "click",
      (event) => {
        const target = event.target as Element | null;
        if (target && typeof target.closest === "function" && target.closest(".tab[data-tab]")) {
          state.youSeg = null;
          state.youStone = null;
        }
      },
      true
    );
  }

  Object.assign(globalThis, {
    renderYou,
    CairnYouLanding: { html: youLandingHtml, groups: YOU_LANDING_GROUPS },
    CairnYouSearchFocus: {
      request: () => {
        searchFocusAt = Date.now();
      },
    },
  });
}
