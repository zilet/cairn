// @ts-check
// Health result arrival card (Today, You, and Records "Compare & follow up").
// LAZY (the health-arrival bundle): Today loads it only when a result arrived today, You
// as its landing paints, Records when a follow-up is opened — each through withBundle.
{
  type Arrival = import("../contracts/health-records.js").ClientHealthResultArrival;
  type DexaCompare = import("../contracts/health-records.js").ClientDexaCompareRead;
  type Measurement = Arrival["measurements"][number];

  const DISMISS_KEY = "cairn-result-dismissed";

  function fmtDate(iso: string | null | undefined): string {
    if (!iso) return "";
    return typeof absDate === "function" ? absDate(iso) : String(iso);
  }

  function recordBtn(id: number, text: string): string {
    return `<button type="button" class="linkbtn" data-result-record="${escAttr(id)}">${escHtml(text)}</button>`;
  }

  function sectionBtn(target: string, text: string): string {
    return `<button type="button" class="linkbtn" data-result-section="${escAttr(target)}">${escHtml(text)}</button>`;
  }

  function rowHtml(label: string, line: string): string {
    if (!line) return "";
    return label
      ? `<p><strong>${escHtml(label)}</strong> ${escHtml(line)}</p>`
      : `<p>${escHtml(line)}</p>`;
  }

  function measurementLine(m: Measurement): string {
    const val = m.value != null ? String(m.value) : m.value_text || "";
    const parts = [val, m.unit || ""].filter(Boolean).join(" ");
    const qual = m.qualifier ? ` (${m.qualifier})` : "";
    return `${m.name}: ${parts}${qual}`.trim();
  }

  function arrivalHeadline(r: Arrival): string {
    if (!r.imaging && !r.dexaCompare?.available && r.changes.length > 0 && r.date) {
      const dateStr = fmtDate(r.date);
      const prevDate = r.previousDate || r.changes.find((c) => c.previousDate)?.previousDate || null;
      const changed =
        typeof r.changedCount === "number" && r.changedCount > 0
          ? r.changedCount
          : r.changes.filter((c) => c.previous != null && c.current !== c.previous).length;
      if (prevDate && changed > 0) {
        return `New labs from ${dateStr}: ${changed} ${changed === 1 ? "thing" : "things"} changed since ${fmtDate(prevDate)}`;
      }
      if (prevDate) {
        return `New labs from ${dateStr}: steady since ${fmtDate(prevDate)}`;
      }
      return `New labs from ${dateStr}`;
    }
    return `${r.title}${r.date ? ` · ${fmtDate(r.date)}` : ""}`;
  }

  type Delta = DexaCompare["deltas"][number];

  /** The pairs that stand open; every other metric folds behind "By region". */
  const DEXA_LEAD = ["body_fat_pct", "fat_mass", "lean_mass", "visceral_fat"];

  function changeWords(d: Delta): string {
    if (d.direction === "steady") return "steady";
    const size = String(d.deltaText || "").replace(/^[+-]/, "");
    return d.direction && size ? `${d.direction} ${size}` : "";
  }

  /** Before over after on the unit's one scale, each number at its bar's end. */
  function dexaPairHtml(d: Delta, max: Map<string, number>, hidden: boolean): string {
    const top = max.get(d.unit) || 0;
    const bar = (value: number, text: string, which: "before" | "after"): string => {
      // A score below zero has no length to draw; its number still says it.
      const share = top > 0 && value >= 0 ? Math.round((value / top) * 100) / 100 : 0;
      return `<span class="dx-row is-${which}"><i class="dx-bar" style="--f:${share}"></i><span class="dx-num">${escHtml(text)}</span></span>`;
    };
    const change = changeWords(d);
    return `<div class="dx-pair"${hidden ? ` aria-hidden="true"` : ""}>
      <span class="dx-head"><strong>${escHtml(d.label)}</strong>${change ? `<span class="dx-change">${escHtml(change)}</span>` : ""}</span>
      ${bar(Number(d.previous), String(d.previousText ?? ""), "before")}${bar(d.current, d.currentText, "after")}
    </div>`;
  }

  function dexaPairsHtml(dexa: DexaCompare): string {
    const pairs = dexa.deltas.filter((d) => d.delta != null && d.previous != null);
    if (!pairs.length) return "";
    const max = new Map<string, number>();
    for (const d of pairs) max.set(d.unit, Math.max(max.get(d.unit) || 0, Math.abs(d.current), Math.abs(Number(d.previous))));
    const lead = DEXA_LEAD.map((key) => pairs.find((d) => d.key === key)).filter((d): d is Delta => !!d);
    const open = lead.length ? lead : pairs.slice(0, 4);
    const rest = pairs.filter((d) => !open.includes(d));
    const rows = open
      .map(
        (d) =>
          `<tr><th scope="row">${escHtml(d.label)}</th><td>${escHtml(d.previousText ?? "")}</td><td>${escHtml(d.currentText)}</td><td>${escHtml(changeWords(d))}</td></tr>`
      )
      .join("");
    const before = fmtDate(dexa.previous?.date);
    const after = fmtDate(dexa.latest?.date);
    const key =
      before && after
        ? `<p class="dx-key" aria-hidden="true"><span class="is-before">${escHtml(before)}</span><span class="is-after">${escHtml(after)}</span></p>`
        : "";
    return `<div class="dx">
      ${key}
      ${open.map((d) => dexaPairHtml(d, max, true)).join("")}
      <div class="sr-only"><table><caption>Scan comparison</caption><thead><tr><th scope="col">Measure</th><th scope="col">${escHtml(before || "Before")}</th><th scope="col">${escHtml(after || "Now")}</th><th scope="col">Change</th></tr></thead><tbody>${rows}</tbody></table></div>
      ${rest.length ? `<details class="dx-more"><summary>By region ›</summary>${rest.map((d) => dexaPairHtml(d, max, false)).join("")}</details>` : ""}
    </div>`;
  }

  function dexaCompareHtml(dexa: DexaCompare | null | undefined, opts: { heading?: string } = {}): string {
    if (!dexa?.available) return "";
    // One scan has nothing to draw against: its figures as a short list.
    const items = dexa.previous
      ? ""
      : dexa.deltas
          .slice(0, 8)
          .map((d) => `<li><strong>${escHtml(d.label)}</strong> ${escHtml(d.currentText)}</li>`)
          .join("");
    const span =
      dexa.days_between != null && dexa.days_between > 0
        ? ` · ${Math.round(dexa.days_between)} days between scans`
        : "";
    return `<section class="health-arrival-dexa">
      ${opts.heading ? `<div class="lbl">${escHtml(opts.heading)}</div>` : ""}
      ${dexa.headline ? `<p class="health-arrival-dexa-h"><strong>${escHtml(dexa.headline)}</strong>${escHtml(span)}</p>` : ""}
      ${dexa.previous ? dexaPairsHtml(dexa) : items ? `<ul>${items}</ul>` : ""}
      ${dexa.now_words ? `<p>${escHtml(dexa.now_words)}</p>` : ""}
    </section>`;
  }

  function guidesHtml(r: Arrival): string {
    if (r.imaging && !r.confirmed) {
      return rowHtml("In Cairn", "Check the extracted details against your report before using them in coaching.");
    }
    if (!r.guides.length) {
      return r.imaging
        ? rowHtml("In Cairn", "Confirmed and filed. No active coaching changes needed from this scan.")
        : "";
    }
    const lines = r.guides
      .map((g) => `<p><strong>${escHtml(g.domain)}</strong> ${escHtml(g.text)}</p>`)
      .join("");
    return `${lines}${sectionBtn("connections", "See connected guidance")}`;
  }

  function imagingBodyHtml(r: Arrival, inRecord: boolean): string {
    const impression = r.impression || r.summary;
    const findings = r.findings && r.findings !== impression ? r.findings : "";
    const measHtml = r.measurements.length
      ? `<ul class="health-arrival-meas">${r.measurements.map((m) => `<li>${escHtml(measurementLine(m))}</li>`).join("")}</ul>`
      : "";
    const sinceHtml = [
      rowHtml("Comparison in report", r.comparison),
      r.previousStudy
        ? `<p><strong>Since last time (${escHtml(fmtDate(r.previousStudy.date))})</strong> ${escHtml(r.previousStudy.summary || "Earlier comparable study on file.")} ${recordBtn(r.previousStudy.id, "Open previous study")}</p>`
        : "",
    ]
      .filter(Boolean)
      .join("");

    const noteDate = r.clinicianNote?.date ? ` · ${fmtDate(r.clinicianNote.date)}` : "";
    const noteHtml = r.clinicianNote
      ? `<section class="health-arrival-layer"><h4>Clinician note${escHtml(noteDate)}</h4>${r.clinicianNote.text ? `<p>${escHtml(r.clinicianNote.text)}</p>` : ""}${recordBtn(r.clinicianNote.id, "Read clinician note")}</section>`
      : "";

    const recsHtml = r.recommendations.length
      ? `<ul>${r.recommendations
          .map(
            (rec) =>
              `<li>${escHtml(rec.text)}${rec.timeframe ? ` · ${escHtml(rec.timeframe)}` : ""}${rec.status && rec.status !== "unknown" ? ` <span>Status: ${escHtml(rec.status)}</span>` : ""}</li>`
          )
          .join("")}</ul>`
      : "";

    const followupInner = `${sinceHtml}
        ${noteHtml}
        <section class="health-arrival-layer">
          <h4>What Cairn takes from it</h4>
          ${guidesHtml(r)}
          ${recsHtml}
        </section>
        ${visitPrepHtml(r)}`;

    return `<section class="health-arrival-layer">
        <h4>Radiologist report</h4>
        ${impression ? rowHtml("Impression", impression) : ""}
        ${findings ? rowHtml("Findings", findings) : ""}
        ${measHtml}
      </section>
      ${inRecord ? followupInner : `<details><summary>Follow up on this result</summary>${followupInner}</details>`}`;
  }

  function visitPrepHtml(r: Arrival): string {
    if (!r.question && !r.recheck) {
      return `<div class="health-arrival-links">${sectionBtn("share", "Questions & doctor packet")} ${sectionBtn("checkup", "Checkup")}</div>`;
    }
    return `<h3>Visit preparation across your records</h3>
      ${rowHtml("Question", r.question || "")}
      ${rowHtml("Recheck", r.recheck || "")}
      <div class="health-arrival-links">${sectionBtn("share", "Questions & doctor packet")} ${sectionBtn("checkup", "Checkup")}</div>`;
  }

  function labChangeLine(m: Arrival["changes"][number]): string {
    const prev =
      m.previous && m.previousDate
        ? `Previously ${escHtml(m.previous)} on ${escHtml(fmtDate(m.previousDate))}`
        : "First comparable reading";
    return `<li><strong>${escHtml(m.name)}</strong> ${escHtml(m.current)} <span>${prev}</span></li>`;
  }

  function labsBodyHtml(r: Arrival, inRecord: boolean): string {
    const dexaHtml = dexaCompareHtml(r.dexaCompare);
    const hasDexa = !!r.dexaCompare?.available;
    const topChanges = hasDexa ? [] : r.changes.slice(0, 2);
    const restChanges = hasDexa ? [] : r.changes.slice(2);
    const extraCount = hasDexa ? 0 : restChanges.length + r.more;
    const moreLine =
      !hasDexa && r.more > 0
        ? `<p class="health-arrival-more">+ ${escHtml(r.more)} more ${r.more === 1 ? "marker" : "markers"}</p>`
        : "";
    const layer3 = r.guides.length
      ? `<section class="health-arrival-layer"><h4>What Cairn takes from it</h4>${guidesHtml(r)}</section>`
      : "";
    const followupInner = `${restChanges.length ? `<ul>${restChanges.map(labChangeLine).join("")}</ul>` : ""}
        ${moreLine}
        ${r.changes.length ? sectionBtn("markers", "All marker trends") : ""}
        ${layer3}
        ${visitPrepHtml(r)}`;
    const summaryLabel = extraCount > 0 ? `Follow up on this result · +${escHtml(extraCount)} more` : "Follow up on this result";
    return `${!hasDexa && r.summary ? rowHtml("", r.summary) : ""}
      ${dexaHtml}
      ${topChanges.length ? `<ul>${topChanges.map(labChangeLine).join("")}</ul>` : ""}
      ${inRecord ? followupInner : `<details><summary>${summaryLabel}</summary>${followupInner}</details>`}`;
  }

  /** A result this many days past the day it was read folds to one row. */
  const FRESH_DAYS = 7;

  function isOld(day: string | null | undefined): boolean {
    const read = Date.parse(`${String(day || "").slice(0, 10)}T12:00:00Z`);
    const today = typeof localISO === "function" ? Date.parse(`${localISO()}T12:00:00Z`) : NaN;
    return Number.isFinite(read) && Number.isFinite(today) && today - read > FRESH_DAYS * 86_400_000;
  }

  /** The one row an old result leaves: "DEXA · Nov 24 · compared with Jun 2", into the record. */
  function oldResultRowHtml(row: { id: number; label: string; date?: string | null; previousDate?: string | null; review?: boolean }): string {
    const day = (iso: string | null | undefined): string =>
      !iso ? "" : typeof shortDate === "function" ? shortDate(iso) : String(iso);
    const words = [
      row.label,
      day(row.date),
      row.previousDate ? `compared with ${day(row.previousDate)}` : "",
      row.review ? "to review" : "",
    ]
      .filter(Boolean)
      .join(" · ");
    return `<button type="button" class="you-old-result" data-result-record="${escAttr(row.id)}"><span>${escHtml(words)}</span><span class="chev" aria-hidden="true">›</span></button>`;
  }

  function healthArrivalHtml(
    r: Arrival,
    today: boolean,
    inRecord = false
  ): string {
    // You's landing only: Today's card and a record's own page always read whole.
    if (!today && !inRecord && isOld(r.processedOn)) {
      return oldResultRowHtml({
        id: r.id,
        label: r.kind === "dexa" ? "DEXA" : r.title,
        date: r.date,
        previousDate: r.dexaCompare?.previous?.date ?? r.previousDate ?? null,
        review: r.imaging && !r.confirmed,
      });
    }
    const eyebrow = today ? "New result" : inRecord ? "Your result" : "Latest result";
    const headline = arrivalHeadline(r);
    const body = r.imaging ? imagingBodyHtml(r, inRecord) : labsBodyHtml(r, inRecord);
    const primaryAction = inRecord ? "" : recordBtn(r.id, r.imaging && !r.confirmed ? "Review report" : "Open record");
    const dismissAction = today ? '<button class="linkbtn" data-result-dismiss type="button">Dismiss</button>' : "";
    const actions = primaryAction || dismissAction
      ? `<div class="health-arrival-actions">${primaryAction}${dismissAction}</div>`
      : "";
    return `<article class="health-arrival" aria-labelledby="healthResultTitle-${escAttr(r.id)}">
      <div class="lbl">${eyebrow}</div>
      <h2 id="healthResultTitle-${escAttr(r.id)}">${escHtml(headline)}</h2>
      ${body}
      ${actions}
    </article>`;
  }

  /** `loaded` is the arrival the caller already read (Today); otherwise it is asked for here. */
  async function mountHealthArrival(host: HTMLElement, today: boolean, documentId?: number, loaded?: Arrival): Promise<void> {
    try {
      const path = documentId
        ? `/health-docs/arrival?document=${documentId}`
        : today
          ? "/health-docs/arrival?today=1"
          : "/health-docs/arrival";
      const result = loaded ?? ((await api(path)) as Arrival | null);
      if (!host.isConnected) return;
      if (!result?.id) {
        if (documentId) host.textContent = "A comparison is available once this record has been read.";
        return;
      }
      if (today) {
        try {
          if (localStorage.getItem(DISMISS_KEY) === String(result.id)) return;
        } catch {
          /* private browsing */
        }
      }
      host.innerHTML = healthArrivalHtml(result, today, !!documentId);
      host.querySelectorAll<HTMLButtonElement>("[data-result-record]").forEach((button) => {
        button.onclick = () => {
          const id = button.dataset.resultRecord;
          if (
            id &&
            state.tab === "stand" &&
            state.standSeg === "records" &&
            typeof CairnHealthDocs !== "undefined" &&
            CairnHealthDocs.highlightHealthDoc?.(id)
          ) {
            return;
          }
          state.pendingHealthDocId = id;
          state.standDomain = null;
          state.standSeg = "records";
          activateTab("stand");
        };
      });
      host.querySelectorAll<HTMLButtonElement>("[data-result-section]").forEach((button) => {
        button.onclick = () => {
          state.standDomain = null;
          state.standSeg = button.dataset.resultSection as ClientStandSection;
          activateTab("stand");
        };
      });
      const dismiss = host.querySelector<HTMLButtonElement>("[data-result-dismiss]");
      if (dismiss) {
        dismiss.onclick = () => {
          try {
            localStorage.setItem(DISMISS_KEY, String(result.id));
          } catch {
            /* current visit only */
          }
          host.replaceChildren();
          if (typeof api === "function") {
            void api(`/health-docs/${result.id}/arrival/dismiss`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: "{}",
            }).catch(() => {});
          }
        };
      }
    } catch {
      if (documentId && host.isConnected) {
        host.textContent = "Couldn’t load this comparison. Close it and open it again to retry.";
      }
    }
  }

  Object.assign(globalThis, { mountHealthArrival, healthArrivalHtml, dexaCompareHtml, oldResultRowHtml, isOldResult: isOld });
}
