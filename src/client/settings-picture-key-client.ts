// @ts-check
// Settings -> Automation: the picture (Gemini) key card. Its own door and its own
// paint; nothing here rides the Settings save bar.
{
  function pictureKeyRecord(value: unknown): Record<string, unknown> {
    return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  }

  function pictureKeyEl<T extends Element = HTMLElement>(root: ParentNode, selector: string): T | null {
    return root.querySelector<T>(selector);
  }

  /**
   * The picture (Gemini) key: which one is in use and whether Google takes it. The
   * key itself never reaches this page; the field opens empty and saves on its own.
   */
  function pictureKeyHtml(
    settings: unknown,
    ui: { open?: "edit" | "remove"; note?: string; busy?: boolean } = {}
  ): string {
    const s = pictureKeyRecord(settings);
    const source = String(s.gemini_api_key_source || "none");
    const verdict = String(s.gemini_key_state || "unchecked");
    const unreadable = verdict === "unreadable";
    const inUse = unreadable
      ? "The saved key can't be read; add it again."
      : source === "settings" ? "Using the key saved here."
        : source === "env" ? "Using the key from the server's file."
          : "No key yet. Pictures need one.";
    const state =
      unreadable || source === "none" ? ""
        : verdict === "works" ? "Works."
          : verdict === "invalid" ? "Google says this key isn't valid." : "Not checked yet.";
    const stored = s.secrets_encrypted_at_rest
      ? ""
      : `<div class="sess-line muted">A key saved here is stored unencrypted on this server.</div>`;
    const off = ui.busy ? " disabled" : "";
    const openLabel = !unreadable && source !== "none" ? "Replace key" : "Add key";
    const actions =
      ui.open === "edit"
        ? `<div class="field"><label for="pictureKeyInput">New key</label>
            <input id="pictureKeyInput" type="password" autocomplete="off" autocapitalize="off" spellcheck="false"${off}></div>
          <button type="button" class="ghostbtn" id="pictureKeySave"${off}>${ui.busy ? "Checking…" : "Save and check"}</button>
          <button type="button" class="ghostbtn" id="pictureKeyCancel"${off}>Cancel</button>`
        : ui.open === "remove"
          ? `<div class="sess-line">Remove the saved key?</div>
            <button type="button" class="ghostbtn" id="pictureKeyRemoveYes"${off}>Yes, remove it</button>
            <button type="button" class="ghostbtn" id="pictureKeyCancel"${off}>Keep it</button>`
          : `<button type="button" class="ghostbtn" id="pictureKeyOpen">${openLabel}</button>
            ${source === "settings" ? `<button type="button" class="ghostbtn" id="pictureKeyRemove">Remove saved key</button>` : ""}`;
    return `
      <div class="set-card-head"><h2 class="set-card-h">Picture key</h2><span class="lbl">Gemini</span></div>
      <div class="sess-line">${escHtml(inUse)}</div>
      ${state ? `<div class="sess-line" id="pictureKeyState">${escHtml(state)}</div>` : ""}
      ${stored}
      <div class="picture-key-actions">${actions}</div>
      ${ui.note ? `<div class="sess-line" id="pictureKeyNote" role="status">${escHtml(ui.note)}</div>` : ""}
      <div class="sess-line muted">Make a key at <a href="${escAttr("https://aistudio.google.com/apikey")}" target="_blank" rel="noopener">Google AI Studio</a>.</div>`;
  }

  // The picture key card has its own door and never touches the working model: the
  // typed key lives in the input alone and is gone once the server has answered.
  function mount(card: HTMLElement, deps: ClientSettingsSourcesAutomationControllerDeps): void {
    type Ui = { open?: "edit" | "remove"; note?: string; busy?: boolean };
    const notes: Record<string, string> = {
      works: "Saved. Google accepted it.",
      unverified: "Saved, but it couldn't be checked just now.",
      invalid: "Google says that key isn't valid. Nothing was changed.",
      malformed: "That doesn't look like a key. Paste it with no spaces.",
    };
    const adopt = (value: unknown): void => {
      const next = pictureKeyRecord(value);
      for (const field of ["gemini_api_key_configured", "gemini_api_key_source", "gemini_key_state"]) {
        if (field in next) deps.settings[field] = next[field];
      }
      deps.onPictureKeyWrite?.();
    };
    const on = (selector: string, type: string, handler: (event: Event) => void): void => {
      pictureKeyEl(card, selector)?.addEventListener(type, handler);
    };
    const send = async (path: string, method: string, body: unknown): Promise<Record<string, unknown> | null> => {
      try {
        return pictureKeyRecord(
          await deps.api(path, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
        );
      } catch {
        return null;
      }
    };
    const save = async (): Promise<void> => {
      const input = pictureKeyEl<HTMLInputElement>(card, "#pictureKeyInput");
      const key = input?.value.trim();
      if (!input || !key || input.disabled) return;
      // Disabled in place, not repainted: a failed request keeps what was pasted.
      input.disabled = true;
      const button = pictureKeyEl<HTMLButtonElement>(card, "#pictureKeySave")!;
      button.disabled = true;
      button.textContent = "Checking…";
      const res = await send("/settings/picture-key", "POST", { key });
      if (!res) {
        input.disabled = false;
        button.disabled = false;
        button.textContent = "Save and check";
        deps.toast("Couldn't reach Cairn. Try again.");
        return;
      }
      input.value = "";
      if (res.ok) adopt(res.settings);
      paint({ open: res.ok ? undefined : "edit", note: notes[String(res.result)] });
    };
    const remove = async (): Promise<void> => {
      paint({ open: "remove", busy: true });
      const res = await send("/settings", "PUT", { clear_gemini_api_key: true });
      if (!res) return paint({ note: "Couldn't reach Cairn. Try again." });
      adopt(res.settings);
      paint({ note: "Removed." });
    };
    const wire = (): void => {
      on("#pictureKeyOpen", "click", () => paint({ open: "edit" }));
      on("#pictureKeyRemove", "click", () => paint({ open: "remove" }));
      on("#pictureKeyCancel", "click", () => paint({}));
      on("#pictureKeyRemoveYes", "click", () => void remove());
      on("#pictureKeySave", "click", () => void save());
      on("#pictureKeyInput", "keydown", (event) => {
        if ((event as KeyboardEvent).key === "Enter") void save();
      });
    };
    function paint(ui: Ui): void {
      card.innerHTML = pictureKeyHtml(deps.settings, ui);
      wire();
      if (ui.open === "edit") pictureKeyEl<HTMLInputElement>(card, "#pictureKeyInput")?.focus?.();
    }
    paint({});
  }

  const CAIRN_PICTURE_KEY = { html: pictureKeyHtml, mount };

  Object.assign(globalThis, { CairnPictureKey: CAIRN_PICTURE_KEY });

  if (typeof window !== "undefined") {
    window.CairnPictureKey = CAIRN_PICTURE_KEY;
  }
}
