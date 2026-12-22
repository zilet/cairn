// @ts-check
// Pure Today Brief rendering helpers for the vanilla PWA.

type ClientDayRead = import("../contracts/client.js").ClientDayRead;

type TodayBriefRead = Partial<ClientDayRead> & {
  _provisional?: unknown;
  // Set once loadBrief's fetch has definitively failed (not merely still in
  // flight) — lets the shimmer stop even though the fallback content stays
  // provisional (never persisted as the real read).
  _failed?: unknown;
  override?: unknown;
};

type TodayBriefMeta = {
  word: string;
  glyph: string;
  lead: string;
  kicker?: string;
};

type TodayBriefOverride = {
  intent: string;
  label: string;
};

// One reading-grammar contributor row behind the Brief's "why" (VISION.md
// Amendment 2): a plain-language state line led by a tone pip — sage `ok`,
// terracotta `watch` (the day's lever), neutral `quiet` (informational / thin
// data). Rendered by CairnUiReads.contributorRowsHtml.
type TodayBriefSignalRow = { label: string; state: string; tone: "ok" | "watch" | "quiet" };

// The launch card's facts, folded into the Brief when the Brief itself carries the
// start for today's session (renderToday suppresses the card then — one action,
// one button). Plain text; the Brief escapes it.
type TodayBriefSessionFold = {
  date: string;
  // Work is already logged on today's session ("Continue", not "Start").
  started: boolean;
  // "1 of 5 logged", "5 movements", "4 lifts" — the card's own progress words.
  progress: string;
  minutes: number | null;
  count?: number | null; // lifts in the session: the NOW card's idle bars (absent → none)
  // Guardrails and the anchor line: behind "tap to see why", never on the card's face.
  lines: string[];
  rx?: string | null; // the anchor (or first) lift's prescription, on the meta line until started
  // The exact preview the card would have bound its start to.
  preview?: unknown;
  live?: TodayBriefLive | null; // where a started session stands (the live card)
};

type TodayBriefHtmlOptions = {
  showPlan?: boolean;
  // The programmed day today's read is pointing at ("Push", "Pull"), resolved by
  // the controller from the read's own plan selection. Only used to LABEL the
  // train-anyway action once the athlete's own pattern has earned it — an absent
  // name simply keeps the generic label.
  planDayName?: unknown;
  // Whether the plan/logging surface below is rendering the finished-session
  // "Log more" done card. On a `done` read, when neither showPlan nor showDone
  // is true nothing below the Brief offers a way in — see the entry action below.
  showDone?: boolean;
  isToday?: boolean;
  activeOverride?: unknown;
  morph?: boolean;
  reducedMotion?: boolean;
  // The server already answered "no" to a rest-trade on this date. The offer stays
  // gone for the rest of the day rather than reappearing on the next repaint.
  tradeRefused?: boolean;
  // The plan surface's "nothing to launch" witness (undefined: Start still offered), and the
  // server's open session, whose `label` is every start action's one wording.
  nothingToStart?: boolean;
  open?: import("../contracts/client-api.js").ClientOpenSession | null;
  // Set only when the Brief carries the start AND the launch card below was
  // dropped for it; see TodayBriefSessionFold.
  session?: TodayBriefSessionFold | null;
};

(() => {
  const BRIEF_KIND: Record<string, TodayBriefMeta> = {
    rest: { word: "Rest", glyph: "◐", lead: "A quiet day" },
    easy: { word: "Easy", glyph: "◑", lead: "Keep it light" },
    train: { word: "Train", glyph: "◆", lead: "Good to go" },
    done: { word: "Done", glyph: "✓", lead: "You're done for today", kicker: "Trained today" },
  };

  const BRIEF_OVERRIDES: TodayBriefOverride[] = [
    { intent: "rough night", label: "Rough night" },
    { intent: "short on time", label: "Short on time" },
    { intent: "give me an easy day", label: "Easy day instead" },
  ];

  function todayBriefKind(read: TodayBriefRead | null | undefined): string {
    const kind = String(read?.kind || "");
    return BRIEF_KIND[kind] ? kind : "train";
  }

  // A day the week keeps for cross-training is named (server), never "REST DAY".
  function todayBriefKicker(read: TodayBriefRead | null | undefined, kind: string): string {
    const cross = (read?.signals as { template_rest_day?: { day_name?: string } } | undefined)?.template_rest_day?.day_name;
    const meta = todayBriefMeta(read);
    return (kind === "rest" && cross) || meta.kicker ? String((kind === "rest" && cross) || meta.kicker).toUpperCase() : `${meta.word.toUpperCase()} DAY`;
  }

  function todayBriefMeta(read: TodayBriefRead | null | undefined): TodayBriefMeta {
    return BRIEF_KIND[todayBriefKind(read)];
  }

  function todayBriefProvisionalRead(): ClientDayRead & { _provisional: boolean } {
    return {
      kind: "train",
      headline: "Today",
      why: "",
      focus: null,
      est_minutes: null,
      signals: {},
      source: "deterministic",
      _provisional: true,
    };
  }

  function todayBriefRedirect(action: unknown, label: unknown, primary?: boolean): string {
    return `<button class="brief-redirect${primary ? " brief-redirect-primary" : ""}" data-redirect="${escAttr(action)}">${escHtml(label)}</button>`;
  }

  // SAY EACH FACT ONCE. A secondary line (a subtitle, a focus, a "why") renders only
  // when it adds something to the lines already shown in the same card: never when
  // it equals one of them or is contained in one, and never when it merely restates
  // one with a scrap of decoration ("Day 3 · <the title>"). Comparison ignores case,
  // punctuation and whitespace and matches whole words only, so "Push" is contained
  // in "Push · in progress" but not in "Push-ups". Returns the candidate trimmed, or
  // "" when it would repeat what is already on screen.
  function todayBriefDistinctLine(candidate: unknown, ...shown: unknown[]): string {
    const raw = candidate == null ? "" : String(candidate).trim();
    // Letters, digits, and hyphens/apostrophes INSIDE a word ("push-ups",
    // "quad-dominant") survive; every other mark is a word break.
    const words = (value: unknown): string =>
      String(value ?? "")
        .toLocaleLowerCase()
        .replace(/[^\p{L}\p{N}'’-]+/gu, " ")
        .replace(/(^|\s)['’-]+|['’-]+(?=\s|$)/g, " ")
        .replace(/\s+/g, " ")
        .trim();
    const own = words(raw);
    if (!own) return "";
    for (const line of shown) {
      const other = words(line);
      if (!other) continue;
      if (` ${other} `.includes(` ${own} `)) return "";
      if (` ${own} `.includes(` ${other} `)) {
        // What is left once the repeated line is taken out: two words or fewer
        // ("day 3") is decoration, not a new fact.
        const rest = ` ${own} `.replace(` ${other} `, " ").trim();
        if (rest.split(" ").filter(Boolean).length < 3) return "";
      }
    }
    return raw;
  }

  function todayBriefVisibleOverrides(args: {
    kind?: unknown;
    estMinutes?: unknown;
    activeOverride?: unknown;
  }): TodayBriefOverride[] {
    const kind = String(args.kind || "");
    const activeOverride = String(args.activeOverride || "");
    const estMinutes = args.estMinutes == null ? null : Number(args.estMinutes);
    return BRIEF_OVERRIDES.filter((option) => {
      if (option.intent === activeOverride) return false;
      if (kind === "easy" && option.intent === "give me an easy day") return false;
      if (kind === "rest" && option.intent === "rough night") return false;
      if (estMinutes != null && estMinutes <= 30 && option.intent === "short on time") return false;
      return true;
    });
  }

  // Which surface the server's lead arbitration handed the position of prominence
  // to (`ClientTodayAttention`). "" when the payload carries no decision — an older
  // server, a cached response, or a non-live date — in which case the Brief keeps
  // the lead exactly as it always has.
  function todayBriefAttentionPrimary(read: TodayBriefRead | null | undefined): string {
    const attention = read?.attention;
    if (!attention || typeof attention !== "object") return "";
    const primary = String(attention.primary || "");
    return primary || "";
  }

  // The Brief yields the lead only when the server says another surface earns it.
  // It never disappears and loses nothing — it stays first on the page, carrying
  // every control it had; `brief-quiet` is purely the emphasis hook.
  function todayBriefYieldsLead(read: TodayBriefRead | null | undefined): boolean {
    const primary = todayBriefAttentionPrimary(read);
    return !!primary && primary !== "brief";
  }

  // Agent health is no longer the Brief's to say (v2 wave 7): a read that fell back to
  // Cairn's own baseline reads exactly like any other read here, and where the agent
  // layer stands NOW is one quiet line in You > Settings > Agents, which clears itself
  // once a later run succeeds (agentStateLine, settings-agents-client.ts).

  function todayBriefPeriodizationHtml(read: TodayBriefRead | null | undefined): string {
    const context = read?.periodization_context;
    if (!context || typeof context !== "object") return "";
    const recovery = context.recovery_overlay;
    const block = context.program_block;
    const rows: string[] = [];
    if (recovery && typeof recovery === "object") {
      const day = Math.max(1, Math.min(7, Math.round(Number(recovery.day_index) || 1)));
      rows.push(
        `<button class="brief-clock-row" data-redirect="view-program" title="See the reduced recovery plan"><span class="brief-clock-mark" aria-hidden="true">↘</span><span>${escHtml(`Recovery week · Day ${day} of 7 · reduced volume`)}</span></button>`
      );
    }
    if (block && typeof block === "object") {
      const week = Math.max(1, Math.round(Number(block.week_index) || 1));
      const total = Math.max(week, Math.round(Number(block.total_weeks) || week));
      const goal = String(block.goal || "Training block")
        .trim()
        .slice(0, 200);
      rows.push(
        `<button class="brief-clock-row" data-redirect="view-program" title="Calendar program-block counter"><span class="brief-clock-mark" aria-hidden="true">◷</span><span>${escHtml(`${goal} · Week ${week} of ${total}`)}</span></button>`
      );
    }
    return rows.length ? `<div class="brief-clocks" aria-label="Program timing">${rows.join("")}</div>` : "";
  }

  // The specific, athlete-facing sentence behind a rest/easy read — rendered only
  // when it says something the `why` above it doesn't already say. A read with no
  // specific reason renders NOTHING: engineering prose about policies and
  // boundaries must never reach the athlete as if it were coaching.
  function todayBriefDecisiveReason(read: TodayBriefRead | null | undefined, kind: string): string {
    const decision = read?.decision;
    if (kind !== "rest" && kind !== "easy") return "";
    if (!decision || typeof decision !== "object") return "";
    const reason = String(decision.reason || "")
      .trim()
      .slice(0, 160);
    const normalized = (value: unknown): string =>
      String(value ?? "")
        .toLocaleLowerCase()
        .replace(/\s+/g, " ")
        .replace(/[.!?]+$/g, "")
        .trim();
    return reason && normalized(reason) !== normalized(read?.why) ? reason : "";
  }

  // The guided recovery menu on a rest/easy day: a short optional line + a
  // handful of low-key rows. Each row is now a TAP — the owner asked for the menu
  // to be actionable ("tap on that gentle mobility and get that plan running
  // today"), so an option carries its own minutes/focus/detail and hands them to
  // the session-suggest lane. The invitation is unchanged: nothing is required,
  // resting is still a perfectly good answer beside every option, and the tap only
  // happens when the athlete makes it. Rendered only for rest/easy kinds; a
  // train/done read (or an absent/malformed payload) gets nothing. Every
  // interpolated string is escaped.
  function todayBriefRecoveryHtml(read: TodayBriefRead | null | undefined, kind: string): string {
    if (kind !== "rest" && kind !== "easy") return "";
    const recovery = read?.recovery as { line?: unknown; options?: unknown } | null | undefined;
    if (!recovery || typeof recovery !== "object") return "";
    const line = recovery.line == null ? "" : String(recovery.line).trim();
    const options = Array.isArray(recovery.options) ? recovery.options : [];
    const rows = options
      .map((opt) => {
        const o = (opt && typeof opt === "object" ? opt : {}) as {
          label?: unknown;
          detail?: unknown;
          minutes?: unknown;
        };
        const label = o.label == null ? "" : String(o.label).trim();
        const detail = o.detail == null ? "" : String(o.detail).trim();
        if (!label && !detail) return "";
        const minutesNum = o.minutes == null ? null : Number(o.minutes);
        const mins =
          minutesNum != null && Number.isFinite(minutesNum) && minutesNum > 0
            ? ` <span class="brief-recovery-opt-mins">· ${escHtml(String(Math.round(minutesNum)))} min</span>`
            : "";
        // minutes/detail ride on the element so the tap handler never has to
        // re-parse the rendered copy back into a request.
        const attrs = [
          `data-recovery-opt="${escAttr(label)}"`,
          minutesNum != null && Number.isFinite(minutesNum) && minutesNum > 0
            ? `data-recovery-min="${escAttr(String(Math.round(minutesNum)))}"`
            : "",
          detail ? `data-recovery-detail="${escAttr(detail)}"` : "",
        ]
          .filter(Boolean)
          .join(" ");
        return `<button type="button" class="brief-recovery-opt" ${attrs}>${label ? `<span class="brief-recovery-opt-label">${escHtml(label)}${mins}</span>` : ""}${detail ? `<span class="brief-recovery-opt-detail">${escHtml(detail)}</span>` : ""}</button>`;
      })
      .filter(Boolean)
      .join("");
    if (!rows && !line) return "";
    return `<div class="brief-recovery">${line ? `<p class="brief-recovery-line">${escHtml(line)}</p>` : ""}${rows ? `<div class="brief-recovery-list">${rows}</div>` : ""}</div>`;
  }

  // The week-wins reassurance, threaded from today-session-status-client.ts's done
  // card (doneWeekHtml) onto rest/easy Briefs — the reassurance that training has
  // actually been happening matters most on a day with no session card to carry it.
  // Reuses the SAME sentence/rules: absent on a zero-training week, no "0 of 7".
  function todayBriefWeekHtml(read: TodayBriefRead | null | undefined, kind: string): string {
    if (kind !== "rest" && kind !== "easy") return "";
    const week = read?.week;
    if (!week || typeof week !== "object") return "";
    const helper = (globalThis as any).CairnTodaySessionStatus?.weekHtml;
    if (typeof helper !== "function") return "";
    const html = helper({ week });
    return html ? String(html).replace('class="done-week"', 'class="done-week brief-week"') : "";
  }

  // The morning wake-up review (W4.7): one quiet passage ABOVE today's
  // suggestion — "since yesterday" plus one or two sentences, collapsed
  // entirely when the server sent nothing (silence is the calm default, not a
  // loading state). Only shown on today's own Brief: a routed past date is
  // already looking backward, and "since yesterday" on it would misdate whose
  // yesterday is being described.
  function todayBriefLookBackHtml(read: TodayBriefRead | null | undefined, isToday: boolean): string {
    if (!isToday) return "";
    const lookBack = read?.look_back;
    if (!lookBack || typeof lookBack !== "object") return "";
    const passages = Array.isArray(lookBack.passages)
      ? lookBack.passages.filter((p) => typeof p === "string" && p.trim())
      : [];
    const win = typeof lookBack.win === "string" && lookBack.win.trim() ? lookBack.win.trim() : "";
    const sentences = [...passages, win].filter(Boolean);
    if (!sentences.length) return "";
    return `<div class="brief-lookback">
      <div class="brief-lookback-lbl lbl">Since yesterday</div>
      <p class="brief-lookback-txt">${sentences.map((sentence) => escHtml(sentence)).join(" ")}</p>
    </div>`;
  }

  // A bare clock time only means "today" on today. Browsing back to an earlier
  // date, "Updated 6:12 AM" reads as this morning when it is a stamp from another
  // day entirely — so a past date says which day.
  function todayBriefStampWhen(raw: unknown, isToday: boolean): string {
    const stamp = raw ? new Date(String(raw)) : null;
    if (!stamp || !Number.isFinite(stamp.getTime())) return "";
    return isToday
      ? stamp.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
      : stamp.toLocaleDateString([], { month: "short", day: "numeric" });
  }

  // Two clocks: `evidence_as_of` is when what the read leaned on last landed, `computed_at`
  // when the sentence was written; when they disagree, say both. Clock times only: the
  // decisive reason is coaching and prints in the Brief's body (todayBriefReasonHtml).
  // The sync line is also the way to ask the watch again (today-brief-actions-client).
  function todayBriefSyncHtml(when: string): string {
    const line = `As of ${when} sync`;
    return `<button type="button" class="brief-sync" data-briefsync aria-label="${escAttr(`${line}. Sync now`)}">${escHtml(line)} · sync now</button><span class="brief-sync-note" role="status"></span>`;
  }
  function todayBriefUpdatedInnerHtml(read: TodayBriefRead | null | undefined, kind: string, isToday = true): string {
    void kind;
    const readWhen = todayBriefStampWhen(read?.computed_at || read?.decision?.computed_at, isToday);
    const evidenceWhen = todayBriefStampWhen(
      (read as { evidence_as_of?: unknown } | null | undefined)?.evidence_as_of,
      isToday
    );
    if (!readWhen && !evidenceWhen) return "";
    if (evidenceWhen && readWhen && evidenceWhen !== readWhen) {
      return `<div class="brief-stamp-line">${todayBriefSyncHtml(evidenceWhen)}</div><div class="brief-stamp-line">${escHtml(`Read at ${readWhen}`)}</div>`;
    }
    if (evidenceWhen) return todayBriefSyncHtml(evidenceWhen);
    return escHtml(`Updated ${readWhen}`);
  }

  // Provenance sits behind "tap to see why": the stamp renders HIDDEN at the foot of
  // that disclosure (today-brief-actions-client reveals it with the why panel).
  function todayBriefUpdatedHtml(read: TodayBriefRead | null | undefined, kind: string, isToday = true): string {
    const inner = todayBriefUpdatedInnerHtml(read, kind, isToday);
    return inner ? `<div class="brief-updated lbl" data-brief-stamp hidden>${inner}</div>` : "";
  }

  // The specific reason behind a rest/easy read, as one quiet line in the Brief's
  // body — it used to ride the clock stamp, which now lives behind the disclosure.
  function todayBriefReasonHtml(read: TodayBriefRead | null | undefined, kind: string): string {
    const reason = todayBriefDecisiveReason(read, kind);
    return reason ? `<p class="brief-reason">${escHtml(reason)}</p>` : "";
  }

  // The launch card's facts inside the NOW card ("5 movements · ~60 min · Row · 150 lb · 3 × 6–8");
  // the engine's guardrail/anchor reasons wait behind "tap to see why" (todayBriefCaveatLines).
  function todayBriefSessionFoldHtml(
    fold: TodayBriefSessionFold | null | undefined,
    shown: { estMinutes: number | null; lines: unknown[]; linesOnly?: boolean }
  ): string {
    if (!fold || typeof fold !== "object") return "";
    const minutes = fold.minutes != null && Number(fold.minutes) > 0 ? Math.round(Number(fold.minutes)) : null;
    // Under the live card the progress/minutes meta steps aside (the live card says it).
    const rx = !fold.started && fold.rx ? String(fold.rx).trim() : "";
    const meta = shown.linesOnly
      ? ""
      : [String(fold.progress || "").trim(), minutes != null && minutes !== shown.estMinutes ? `~${minutes} min` : "", rx]
          .filter(Boolean)
          .join(" · ");
    return meta ? `<div class="brief-session"><div class="brief-session-meta">${escHtml(meta)}</div></div>` : "";
  }

  // The fold's guardrail/anchor lines, each said once, for the hidden "tap to see why" disclosure.
  function todayBriefCaveatLines(fold: TodayBriefSessionFold | null | undefined, shown: unknown[]): string[] {
    if (!fold || typeof fold !== "object") return [];
    const out: string[] = [];
    for (const line of Array.isArray(fold.lines) ? fold.lines : []) {
      const text = todayBriefDistinctLine(line, ...shown, ...out);
      if (text) out.push(text);
    }
    return out;
  }

  // The morning check-in's mount point, and the ONLY place it is allowed to appear:
  // today's own rest/easy Brief, directly under the sentence that asks how the body
  // is. It is a mount, not a prompt — `loadCheckin` (capture.ts) fills it only when
  // nothing is logged for the date and the athlete hasn't waved it off today, and
  // `:empty{display:none}` keeps it invisible until then. A train/done read gets
  // nothing. `signals.wearable_last_night` (server freshness rule) mounts it `data-quiet`.
  function todayBriefCheckinSlotHtml(kind: string, isToday: boolean, read?: TodayBriefRead | null): string {
    if (!isToday || (kind !== "rest" && kind !== "easy")) return "";
    const quiet = (read?.signals as Record<string, unknown> | undefined)?.wearable_last_night === true ? ` data-quiet="1"` : "";
    return `<div id="checkinSlot" class="checkin-slot brief-checkin"${quiet}></div>`;
  }

  // How many recent quiet mornings the athlete trained through with nothing saying it
  // cost them (`easy_outcome_feedback.overridden_and_fine`, server-derived). Two is
  // the point at which "Train anyway" stops being the honest label for what they are
  // about to do.
  function todayBriefOverriddenMornings(read: TodayBriefRead | null | undefined): number {
    const signals = read?.signals && typeof read.signals === "object" ? (read.signals as Record<string, unknown>) : {};
    const feedback =
      signals.easy_outcome_feedback && typeof signals.easy_outcome_feedback === "object"
        ? (signals.easy_outcome_feedback as Record<string, unknown>)
        : null;
    const days = feedback && Array.isArray(feedback.overridden_and_fine) ? feedback.overridden_and_fine : [];
    return days.length;
  }

  // The plan day's own name, as the start button says it ("Start Pull").
  function todayBriefPlanDayLabel(name: unknown): string {
    return String(name ?? "")
      .trim()
      .slice(0, 60);
  }

  // The plan day held light under a rest/easy read, in the server's own words beside
  // the line ("lighter today", `suggestion_label`) — the same caveat Train prints, so
  // the Brief's kicker and its lift line never tell two stories about one morning.
  function todayBriefHeldLabel(read: TodayBriefRead | null | undefined, kind: string): string {
    const line = read?.strength_line;
    const open = !!line && (line.state === "not_started" || line.state === "in_progress");
    return open && line!.suggestion === kind ? String(line!.suggestion_label || "").trim() : "";
  }

  function todayBriefStrengthLineHtml(read: TodayBriefRead | null | undefined, kind: string, kicker = "Today's lift"): string {
    // Guarded: the reading primitives live in the core bundle, absent under a partial boot.
    const reads = (globalThis as { CairnUiReads?: { strengthLineHtml?: Window["CairnUiReads"]["strengthLineHtml"] } })
      .CairnUiReads;
    if (typeof reads?.strengthLineHtml !== "function") return "";
    const quiet = kind === "rest" || kind === "easy";
    const html = reads.strengthLineHtml(read?.strength_line, { kicker, compact: quiet });
    const held = quiet ? todayBriefHeldLabel(read, kind) : "";
    // The held label sits inside the line, under its text (the line's own caveat column).
    const said = held ? html.replace(/<\/div>$/, `<span class="brief-strength-held">${escHtml(held)}</span></div>`) : html;
    return said ? `<div class="brief-strength">${said}</div>` : "";
  }

  function todayBriefHtml(read: TodayBriefRead | null | undefined, options: TodayBriefHtmlOptions = {}): string {
    const kind = todayBriefKind(read);
    const meta = todayBriefMeta(read);
    const estMinutes =
      read?.est_minutes != null && Number(read.est_minutes) > 0 ? Math.round(Number(read.est_minutes)) : null;
    const est = estMinutes != null ? `${estMinutes} min` : "";
    const headline = escHtml(read?.headline || meta.lead);
    const voice = (globalThis as { CairnTodayBriefVoice?: TodayBriefVoiceApi }).CairnTodayBriefVoice;
    const why = read?.why ? (voice ? voice.whyHtml(escHtml(read.why)) : escHtml(read.why)) : "";
    const recovery = todayBriefRecoveryHtml(read, kind) + ((globalThis as { CairnTodayBriefRunLeg?: Window["CairnTodayBriefRunLeg"] }).CairnTodayBriefRunLeg?.html(read, options.isToday === true) ?? "");
    const today = options.isToday === true;
    const quietDay = kind === "rest" || kind === "easy";
    // The week's counts are Horizon's (one home per fact): Today's own Brief never says them.
    const weekWins = today ? "" : todayBriefWeekHtml(read, kind);
    // The forward line rides on train days AND done days — after the work is in,
    // "Next: …" is the so-what that replaces the retired Start-session controls.
    const forward = read?.forward && (kind === "train" || kind === "done") ? escHtml(read.forward) : "";
    const periodization = todayBriefPeriodizationHtml(read);
    // arc (the plan's trajectory) and forward (the next session) rarely say the same
    // thing, so both render; arc yields to periodization, its richer version.
    const arc = read?.arc && !periodization ? escHtml(read.arc) : "";
    // Today's lift in the server's one line — the same words the Session header, the
    // week strip and the Train overview print. On a rest/easy read the Brief itself
    // is the caveat, so only the line rides here.
    const strengthLine = todayBriefStrengthLineHtml(read, kind);
    const line = read?.strength_line;
    const liftOpen = !!line && (line.state === "not_started" || line.state === "in_progress") && !!line.title;
    // The focus, only when the headline and today's lift line do not already say it
    // (and inside the NOW card when there is one).
    const focus = escHtml(
      todayBriefDistinctLine(read?.focus, read?.headline || meta.lead, strengthLine ? line?.text : "")
    );
    const updated = todayBriefUpdatedHtml(read, kind, options.isToday !== false);
    // Today only, under the state line and the check-in: "What's ahead" (the week's days)
    // then the one Horizon glance line, then the push offer when the coach has one open; the push state
    // line rides under the why. The lazy today-ahead bundle fills them (aria-live off, like fuel); the evening "Tomorrow: …" line leads (train-week-tomorrow-client.ts).
    const pathSlot = today ? `<div class="brief-tomorrow-slot" data-brief-tomorrow>${(globalThis as { CairnTrainWeekTomorrow?: { heldHtml(): string } }).CairnTrainWeekTomorrow?.heldHtml() ?? ""}</div><div id="todayStripSlot" class="tstrip-slot" aria-live="off"></div><div id="todayPathSlot" class="tpath-slot" aria-live="off"></div><div id="todayPushOfferSlot" class="tpush-offer-slot" aria-live="off"></div>` : "";
    const pushSlot = today ? `<div id="todayPushSlot" class="tpush-slot" aria-live="off"></div>` : "";
    const reason = todayBriefReasonHtml(read, kind);
    const lookBack = todayBriefLookBackHtml(read, options.isToday !== false);

    const checkinSlot = todayBriefCheckinSlotHtml(kind, options.isToday !== false, read);
    // The athlete's own recent pattern, read back to them as the default. Two quiet
    // mornings trained through with nothing saying it cost them, and "Train anyway"
    // is no longer the honest name for the tap — the plan day is (label and order only).
    const leaning =
      options.isToday === true && (kind === "rest" || kind === "easy") && todayBriefOverriddenMornings(read) >= 2;
    const planDay = leaning ? todayBriefPlanDayLabel(options.planDayName) : "";

    // The NOW card carries the session's own minutes, so the kicker stops saying a second number.
    const fold = kind === "train" && !options.nothingToStart ? options.session : null;
    const foldMinutes = fold && Number(fold.minutes) > 0 ? Math.round(Number(fold.minutes)) : null;
    // They do not lift (`no_lifting`): no session is ever held out as waiting.
    const noLifting = !!(read as { no_lifting?: unknown } | null | undefined)?.no_lifting;
    const actions: string[] = [];
    let sessionFold = "";
    let caveats: string[] = [];
    // The live card is TODAY's alone: a past date's train read never shows a session as under way.
    const live = kind === "train" && options.isToday === true && options.session?.started && voice ? voice.liveHtml(options.session.live) : "";
    if (kind === "train" && !options.nothingToStart && !noLifting) {
      // ONE ACTION, ONE BUTTON, in the server's words (`open.label`); with no open session the
      // lift line / folded launch facts say whether work is logged.
      const inProgress = line?.state === "in_progress" || options.session?.started === true;
      actions.push(todayBriefRedirect("start-session", options.open?.label || `${inProgress ? "Continue" : "Start"} ${liftOpen ? line!.title : "session"}`, true));
      sessionFold = todayBriefSessionFoldHtml(options.session, {
        estMinutes: foldMinutes != null ? null : estMinutes,
        lines: [read?.headline, read?.focus, read?.why, strengthLine ? line?.text : ""],
        linesOnly: !!live,
      });
      caveats = todayBriefCaveatLines(options.session, [read?.headline, read?.focus, read?.why, strengthLine ? line?.text : ""]);
    } else if (kind === "done") {
      // A logged activity alone (no session row) can flip the read to "done"
      // with neither the finished-session card nor a revealed plan below —
      // stranding the athlete with no way to log training. Offer one quiet
      // way in only when nothing else already does.
      // A run-only "done" day with the plan's lift still open names that lift.
      if (!options.showPlan && !options.showDone && !noLifting) {
        actions.push(
          todayBriefRedirect(
            "start-session",
            options.open?.label || (liftOpen ? `${line!.state === "in_progress" ? "Continue" : "Start"} ${line!.title}` : "Log training"),
            // Never the loud button against a rest/easy suggestion.
            liftOpen && !line!.suggestion
          )
        );
      }
    } else if (!options.showPlan && !noLifting) {
      actions.push(
        planDay
          ? todayBriefRedirect("reveal-plan", `Start ${planDay}`, true)
          : todayBriefRedirect("reveal-plan", "Train anyway", false)
      );
    }
    // The trade (take today, rest tomorrow): offered only once the pattern says the
    // quiet morning will be trained through anyway — a suggestion, never a condition.
    // `tradeRefused` (the server's "no", carried by the controller) hides it for good,
    // so a repaint never renders it straight back (see the actions client).
    if (leaning && !options.tradeRefused && !noLifting) {
      actions.push(`<button class="brief-redirect brief-trade" data-tradetomorrow>Train today, rest tomorrow</button>`);
    }
    if (kind !== "done" && !today) actions.push(todayBriefRedirect("ask-session", "Ask for a session", false));

    const activeOverride = String(options.activeOverride || "");
    const steered = !!activeOverride;
    const overrides = todayBriefVisibleOverrides({ kind, estMinutes, activeOverride });
    let steer = "";
    if (options.isToday && kind !== "done" && (overrides.length || steered || !options.nothingToStart)) {
      const reset = steered ? `<button class="brief-steer-reset" data-steerreset>back to today's read</button>` : "";
      const lead = steered ? `<span class="brief-steer-lead">Adjusted · ${escHtml(activeOverride)}</span>` : "";
      steer = `<div class="brief-steer">${lead}<button type="button" class="linkbtn linkbtn-plain brief-adjust-trigger" data-adjust-today>${steered ? "Adjust again" : "Adjust today"}</button>${reset}${todayBriefRedirect("ask-session", "Ask for a session", false)}</div>`;
    }

    const morph = options.morph ? " brief-morph" : "";
    const enter = options.morph ? "" : " reveal";
    const provisional = !!read?._provisional;
    // A terminal fetch failure still paints the provisional fallback content
    // (there's nothing truer to show) but must not shimmer forever — only a
    // genuinely in-flight placeholder does.
    const failed = !!read?._failed;
    const thinking = provisional && !failed && !options.reducedMotion ? " is-thinking" : "";
    const busy = provisional && !failed ? ` aria-busy="true"` : "";
    // The lead arbitration's only mark on the Brief: a de-emphasis hook and the
    // band it landed in. Appended LAST so every existing class-list assertion (and
    // every existing rule) is untouched, and omitted entirely when no decision came.
    const yields = todayBriefYieldsLead(read);
    const quiet = yields ? " brief-quiet" : "";
    const band = todayBriefAttentionPrimary(read) ? ` data-attention="${yields ? "supporting" : "lead"}"` : "";
    const forwardHtml = forward ? `<button class="brief-forward" data-redirect="view-week" title="See your week"><span class="brief-forward-arrow" aria-hidden="true">↗</span><span class="brief-forward-txt">${forward}</span></button>` : "";
    const arcHtml = arc ? `<button class="brief-forward brief-arc" data-redirect="view-program" title="See your plan's arc"><span class="brief-forward-arrow" aria-hidden="true">◷</span><span class="brief-forward-txt">${arc}</span></button>` : "";
    const provenance = `<div id="briefProvenance" class="prov-slot"></div>`;
    // NOW: today's session as ONE card while the Brief carries its start (voice client);
    // any other read keeps a bare wrapper.
    const launch = actions.length ? `<div class="brief-launch">${actions.join("")}</div>` : "";
    const nowCard = !!voice?.nowHtml && kind === "train" && !!(sessionFold || live);
    // THE STATE LINE leads under the why: on a train/done day it is the NOW card (or the
    // bare lift line with its one action); on a rest/easy day the lift line alone (the
    // plan day held light), and the quiet day's own actions wait below its menu — unless they train
    // through these mornings (`planDay`): then starting the plan day leads, the menu follows.
    const liftLeads = quietDay && !!planDay;
    const now = nowCard
      ? voice!.nowHtml({ line: todayBriefStrengthLineHtml(read, kind, ""), focus, title: line?.title, live, fold: sessionFold, idle: fold && !fold.started && !live ? Number(fold.count) || 0 : 0, launch })
      : `<div class="brief-now">${quietDay && !liftLeads ? "" : strengthLine}${live}${sessionFold}${launch}</div>`;
    const stateLine = quietDay && !liftLeads ? strengthLine : now;
    // Today's own Brief has no "Around today" (Coming up and This week carry it now).
    const context =
      options.isToday === true
        ? provenance
        : voice
          ? voice.aroundHtml({ forward: forwardHtml, periodization, arc: arcHtml, provenance, isToday: options.isToday !== false })
          : `${forwardHtml}${periodization}${arcHtml}${provenance}`;
    const caveatHtml = caveats.length
      ? `<div class="brief-caveats" data-brief-caveats hidden>${caveats.map((text) => `<div class="brief-caveat">${escHtml(text)}</div>`).join("")}</div>`
      : "";
    return `<section class="brief brief-${kind}${morph}${enter}${thinking}${quiet}" style="--i:0" aria-live="polite"${busy}${band}>
      ${lookBack}
      <div class="brief-kicker lbl"><span class="brief-glyph" aria-hidden="true">${meta.glyph}</span> ${escHtml(todayBriefKicker(read, kind))}${est && foldMinutes == null && !todayBriefHeldLabel(read, kind) ? ` · ${escHtml(est)}` : ""}</div>
      <h2 class="brief-headline">${headline}</h2>
      ${focus && kind === "train" && !nowCard ? `<div class="brief-focus">${focus}</div>` : ""}
      ${why ? `<p class="brief-why">${why}</p>` : ""}
      ${updated}
      ${caveatHtml}
      <button class="brief-why-more" data-briefwhy aria-expanded="false" hidden>Why today?</button>
      ${reason}
      ${pushSlot}
      ${stateLine}
      ${checkinSlot}
      ${recovery}
      ${quietDay && !liftLeads ? now : ""}
      ${steer}
      ${today ? '<div data-brief-activities></div>' : ""}
      ${pathSlot}${(globalThis as unknown as { CairnTodayBriefAsks?: { slotFor(r: unknown, today: boolean): string } }).CairnTodayBriefAsks?.slotFor(read, today) ?? "" /* the quiet questions, today-brief-asks-client.ts */}
      ${weekWins}
      ${context}
    </section>`;
  }

  // Does the freshly-fetched read differ from what's already painted in a way the
  // athlete would SEE? Structured provenance only participates through the
  // rendered clock/freshness helpers, so private signals and machine rule codes
  // never repaint an otherwise-identical Brief.
  function todayBriefMateriallyDiffers(
    a: TodayBriefRead | null | undefined,
    b: TodayBriefRead | null | undefined
  ): boolean {
    if (!a || !b) return true;
    const str = (value: unknown): string => (value == null ? "" : String(value).trim());
    if ((["kind", "headline", "why", "focus"] as const).some((key) => str(a[key]) !== str(b[key]))) return true;
    const mins = (value: unknown): number | null => {
      const n = Number(value);
      return value == null || !Number.isFinite(n) ? null : Math.round(n);
    };
    if (mins(a.est_minutes) !== mins(b.est_minutes)) return true;
    if (todayBriefPeriodizationHtml(a) !== todayBriefPeriodizationHtml(b)) return true;
    if (todayBriefRecoveryHtml(a, todayBriefKind(a)) !== todayBriefRecoveryHtml(b, todayBriefKind(b)) || JSON.stringify(a.run_leg_choice ?? null) !== JSON.stringify(b.run_leg_choice ?? null) || !(a as { no_lifting?: unknown }).no_lifting !== !(b as { no_lifting?: unknown }).no_lifting || str(a.strength_line?.text) !== str(b.strength_line?.text)) return true;
    if (todayBriefWeekHtml(a, todayBriefKind(a)) !== todayBriefWeekHtml(b, todayBriefKind(b))) return true;
    // The freshness line's REASON is content and repaints; its clock is not. A
    // bare timestamp tick was rewriting the whole Brief (replaceWith + settle
    // animation) for a minute that changed nothing the athlete is reading —
    // exactly the churn this predicate exists to prevent. The stamp catches up on
    // the next real repaint.
    if (todayBriefDecisiveReason(a, todayBriefKind(a)) !== todayBriefDecisiveReason(b, todayBriefKind(b))) return true;
    // Yielding (or reclaiming) the lead changes the Brief's rendered weight, so it
    // is a material difference. The primary SURFACE alone is compared — the rest of
    // the decision is ordering the Brief itself never draws.
    if (todayBriefYieldsLead(a) !== todayBriefYieldsLead(b)) return true;
    if (todayBriefStrengthLineHtml(a, todayBriefKind(a)) !== todayBriefStrengthLineHtml(b, todayBriefKind(b)))
      return true;
    // Crossing the second overridden morning adds a button (and relabels another),
    // so the count is rendered content even though the rest of `signals` is not.
    if (todayBriefOverriddenMornings(a) !== todayBriefOverriddenMornings(b)) return true;
    const hasStamp = (read: TodayBriefRead): boolean => !!(read.computed_at || read.decision?.computed_at);
    if (hasStamp(a) !== hasStamp(b)) return true;
    return false;
  }

  const CAIRN_TODAY_BRIEF = {
    BRIEF_KIND,
    BRIEF_OVERRIDES,
    kind: todayBriefKind,
    meta: todayBriefMeta,
    provisionalRead: todayBriefProvisionalRead,
    redirectHtml: todayBriefRedirect,
    visibleOverrides: todayBriefVisibleOverrides,
    attentionPrimary: todayBriefAttentionPrimary,
    yieldsLead: todayBriefYieldsLead,
    briefHtml: todayBriefHtml,
    materiallyDiffers: todayBriefMateriallyDiffers,
    periodizationHtml: todayBriefPeriodizationHtml,
    updatedHtml: todayBriefUpdatedHtml,
    updatedInnerHtml: todayBriefUpdatedInnerHtml,
    reasonHtml: todayBriefReasonHtml,
    sessionFoldHtml: todayBriefSessionFoldHtml,
    caveatLines: todayBriefCaveatLines,
    distinctLine: todayBriefDistinctLine,
    checkinSlotHtml: todayBriefCheckinSlotHtml,
    overriddenMornings: todayBriefOverriddenMornings,
    planDayLabel: todayBriefPlanDayLabel,
    decisiveReason: todayBriefDecisiveReason,
    recoveryHtml: todayBriefRecoveryHtml,
    lookBackHtml: todayBriefLookBackHtml,
  };

  Object.assign(globalThis, { CairnTodayBrief: CAIRN_TODAY_BRIEF });

  if (typeof window !== "undefined") {
    window.CairnTodayBrief = CAIRN_TODAY_BRIEF as unknown as Window["CairnTodayBrief"];
  }
})();
