import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import vm from "node:vm";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

function escHtml(v) {
  return String(v ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function escAttr(v) {
  return escHtml(v).replace(/"/g, "&quot;");
}

function loadSettingsSurface() {
  const context = { Math, Number, String, Object, Array, Set, escHtml, escAttr };
  context.window = context;
  vm.runInNewContext(readFileSync(join(root, "public/js/date-utils.js"), "utf8"), context);
  vm.runInNewContext(readFileSync(join(root, "public/js/ui-format.js"), "utf8"), context);
  vm.runInNewContext(readFileSync(join(root, "public/js/settings-client.js"), "utf8"), context);
  vm.runInNewContext(readFileSync(join(root, "public/js/settings-surface-model.js"), "utf8"), context);
  vm.runInNewContext(readFileSync(join(root, "public/js/settings-surface-client.js"), "utf8"), context);
  return context.CairnSettingsSurface;
}

test("settings surface normalizes API data into the working model", () => {
  const surface = loadSettingsSurface();
  assert.deepEqual(JSON.parse(JSON.stringify(surface.SET_SEG)), [
    ["sources", "Sources"],
    ["automation", "Automation"],
    ["data", "Data"],
    ["agents", "Agents"],
    ["devices", "Devices"],
    ["system", "System"],
  ]);
  const data = surface.settingsData({
    settings: {
      agent_strategy: "priority",
      agent_routes: { chat: "claude" },
      art_enabled: false,
      update_check_enabled: null,
      garmin_username: "athlete@example.com",
      time_zone: "America/New_York",
      chat_routing_mode: "single",
      chat_profile_bindings: { hidden: { capture: { model: "keep" } }, visible: { coach: { reasoning: "medium" } } },
      model_class_bindings: { claude: { fast: " sonnet ", deep: "opus", junk: 3 }, empty: { fast: "" } },
    },
    agents: [{ name: "claude", enabled: true }, { name: "stub", enabled: false }, { description: "missing name" }],
    research_auto_eligible: { eligible: true, reason: "web_agent_connected" },
  });
  const wm = surface.workingModel(data);

  assert.deepEqual(
    data.agents.map((agent) => agent.name),
    ["claude", "stub"]
  );
  assert.equal(wm.agent_strategy, "priority");
  assert.deepEqual(wm.order, ["claude", "stub"]);
  assert.equal(wm.disabled.has("stub"), true);
  assert.equal(wm.routes.chat, "claude");
  assert.equal(wm.art_enabled, false);
  assert.equal(wm.update_check_enabled, true);
  assert.equal(wm.meal_plan_auto_draft, false, "an absent meal_plan_auto_draft reads as off — plans on request");
  assert.equal(wm.lead_mode, "lead");
  assert.equal("training_drive" in wm, false, "the drive never rides the save bar");
  assert.equal(wm.garmin_username, "athlete@example.com");
  assert.equal(wm.time_zone, "America/New_York");
  assert.equal(wm.chat_routing_mode, "single");
  assert.deepEqual(JSON.parse(JSON.stringify(wm.chat_profile_bindings.hidden)), { capture: { model: "keep" } });
  assert.equal(wm.chat_profile_bindings.visible.coach.reasoning, "medium");
  // The Everyday / Deep work choice rides the working model; a blank value is the CLI default.
  assert.deepEqual(JSON.parse(JSON.stringify(wm.model_class_bindings)), { claude: { fast: "sonnet", deep: "opus" } });
  assert.deepEqual(
    JSON.parse(
      JSON.stringify(surface.workingModel(surface.settingsData({ settings: {}, agents: [] })).model_class_bindings)
    ),
    {},
    "no choice: every CLI's own default"
  );
  assert.equal(surface.routeEligible(data).reason, "web_agent_connected");
});

test("a stored coach model (API-only, no select of its own) rides the working model back on save", () => {
  // Settings -> Agents renders only Everyday / Deep work, but set_settings can bind
  // model_class_bindings[provider].coach; the save bar re-sends wm.model_class_bindings, so
  // dropping the key here would silently undo the athlete's coaching model on any save.
  const surface = loadSettingsSurface();
  const wm = surface.workingModel(
    surface.settingsData({
      settings: { model_class_bindings: { claude: { fast: "sonnet", coach: "opus", deep: "opus" } } },
      agents: [{ name: "claude", enabled: true }],
    })
  );
  assert.deepEqual(JSON.parse(JSON.stringify(wm.model_class_bindings)), {
    claude: { fast: "sonnet", coach: "opus", deep: "opus" },
  });
  // The persisted body is the working model's map as-is (settings-screen.ts persistSettings).
  const screen = readFileSync(join(root, "src/client/settings-screen.ts"), "utf8");
  assert.match(screen, /model_class_bindings: wm\.model_class_bindings,/);
  // And agent_class_order is never in the save body, so a UI save keeps what is stored.
  assert.doesNotMatch(screen, /agent_class_order/);
});

test("settings surface renders source and automation slices without echoing secrets", () => {
  const surface = loadSettingsSurface();
  const wm = {
    garmin_username: `athlete"@example.com`,
    enrich_enabled: true,
    art_enabled: false,
    research_enabled: false,
    lead_mode: "announce_first",
  };

  const sources = surface.sourcesSliceHtml({
    workingModel: wm,
    settings: {
      garmin_password_configured: true,
      garmin_credentials_source: `Settings "saved"`,
    },
    garminStatusHtml: `<span class="sync-text">Never synced</span>`,
  });
  assert.match(sources, /value="athlete&quot;@example\.com"/);
  assert.match(sources, /placeholder="Configured via Settings &quot;saved&quot;"/);
  assert.doesNotMatch(sources, /GARMIN_PASSWORD"/);
  assert.doesNotMatch(sources, /shortcuts:\/\/create-shortcut/);
  assert.match(sources, /Checking connection/);

  const unavailable = surface.appleHealthCardHtml({
    config: { available: false, pairing_available: true },
    connections: [],
  });
  assert.match(unavailable, /This server has no install link configured/);
  assert.match(unavailable, /docs\/APPLE_HEALTH\.md/);
  assert.doesNotMatch(unavailable, /class="ghostbtn ah-install"/);
  assert.doesNotMatch(unavailable, /id="ahConnect"/);
  // The hand-built recipe is gone: the published Shortcut is the only setup path.
  assert.doesNotMatch(unavailable, /id="ahRecipeCopy"|Advanced manual setup|ah-steps/);

  // Pre-publication validate flow: a hand-installed Shortcut can still pair —
  // Connect & test needs only a name + auth, never a published install URL.
  const handInstalled = surface.appleHealthCardHtml({
    config: { available: false, shortcut_name: "Cairn Apple Health Sync", pairing_available: true },
    connections: [],
  });
  assert.match(handInstalled, /This server has no install link configured/);
  assert.doesNotMatch(handInstalled, /class="ghostbtn ah-install"/);
  assert.match(handInstalled, /id="ahConnect"/);
  assert.doesNotMatch(handInstalled, /id="ahRecipeCopy"|Advanced manual setup/);

  const dates = { relTime: (iso) => `rel(${iso})`, absDate: (iso) => `abs(${iso})` };
  const available = surface.appleHealthCardHtml({
    config: {
      available: true,
      install_url: "https://www.icloud.com/shortcuts/abc",
      shortcut_name: "Cairn Apple Health Sync",
      pairing_available: true,
    },
    connections: [
      {
        id: 7,
        label: "iPhone",
        status: "connected",
        created_at: "2026-07-14T12:00:00.000Z",
        last_used_at: null,
      },
    ],
    dates,
  });
  assert.match(available, /Install Apple Health Sync/);
  assert.match(available, /id="ahConnect"/);
  // A never-used connection says what to do next, by name.
  assert.match(available, /Waiting for its first update/);
  assert.match(available, /paired rel\(2026-07-14T12:00:00\.000Z\)/);
  assert.match(available, /title="abs\(2026-07-14\)"/);
  assert.match(available, /Open the Shortcuts app and tap Cairn Apple Health Sync once/);

  const used = surface.appleHealthCardHtml({
    config: { available: true, install_url: "https://www.icloud.com/shortcuts/abc", pairing_available: true },
    connections: [
      {
        id: 8,
        label: "iPhone",
        status: "connected",
        created_at: "2026-07-14T12:00:00.000Z",
        last_used_at: "2026-07-20T06:30:00.000Z",
      },
    ],
    dates,
  });
  assert.match(used, /Last update rel\(2026-07-20T06:30:00\.000Z\)/);
  assert.match(used, /paired rel\(2026-07-14T12:00:00\.000Z\)/);
  assert.doesNotMatch(used, /Open the Shortcuts app/);

  // Without injected date helpers the raw stamp still renders — never "undefined".
  const bare = surface.appleHealthCardHtml({
    config: { available: true, install_url: "https://www.icloud.com/shortcuts/abc", pairing_available: true },
    connections: [{ id: 9, label: "iPhone", status: "connected", created_at: "2026-07-14T12:00:00.000Z" }],
  });
  assert.match(bare, /paired 2026-07-14T12:00:00\.000Z/);
  assert.doesNotMatch(bare, /undefined/);

  const automation = surface.automationSliceHtml({
    workingModel: wm,
    settings: {
      gemini_api_key_configured: true,
      gemini_api_key_source: "env",
    },
    artSpendHtml: "<div>spend</div>",
    researchEligible: { eligible: true, reason: "web_agent_connected" },
  });
  assert.match(automation, /id="enrichEnabled" checked/);
  assert.match(automation, /value="announce_first" selected/);
  assert.doesNotMatch(automation, /id="trainingDrive"/, "no bare toggle: the drive card replaces it");
  assert.match(automation, /<div class="set-card drive-card" id="driveCard" data-save-ignore><\/div>/);
  assert.doesNotMatch(automation, /id="artEnabled" checked/);
  assert.match(automation, /id="mealPlanAutoDraft"/);
  assert.doesNotMatch(automation, /id="mealPlanAutoDraft" checked/, "automatic meal plans render off unless opted in");
  const optedIn = surface.automationSliceHtml({
    workingModel: { ...wm, meal_plan_auto_draft: true },
    settings: {},
    artSpendHtml: "",
    researchEligible: null,
  });
  assert.match(optedIn, /id="mealPlanAutoDraft" checked/);
  assert.match(automation, /turn this on for live, cited research/);
});

test("settings surface exposes status helpers and art spend card", () => {
  const surface = loadSettingsSurface();
  const status = surface.statusHelpers({ relTime: () => "now", absDate: () => "Today" });

  assert.match(
    status.garminStatusLine({ garmin_last_sync_at: "2026-06-29", garmin_last_sync_status: "ok: done" }, false),
    /Synced now · done/
  );
  assert.equal(status.agentOpLabel("chat_distill"), "saved chat to memory");
  assert.equal(status.agentChipState({ configured: true }).label, "✓ Connected");

  const spend = surface.artSpendCardHtml({
    since_enabled: { est_cost_usd: 0.004, images_generated: 1, reused: 2, est_saved_usd: 0.01 },
    all_time: { est_cost_usd: 1.23, images_generated: 4 },
    enabled_at: "2026-06-29T12:00:00Z",
    cached_assets: 5,
  });
  assert.match(spend, /\$0\.0040/);
  assert.match(spend, /1 image generated/);
  assert.match(spend, /5 cached/);
});

test("Settings opens onto Sources by default, with Agents, Devices & System pushed to the end", () => {
  const surface = loadSettingsSurface();
  const keys = JSON.parse(JSON.stringify(surface.SET_SEG)).map(([key]) => key);
  assert.equal(keys[0], "sources");
  assert.equal(keys.includes("you"), false, "the old You slice is the You home's landing now");
  assert.deepEqual(keys.slice(-3), ["agents", "devices", "system"]);

  // The default lives in ONE place — the route definitions — and every call site
  // reads it from there. It used to be a "you" literal repeated at three call
  // sites while the definitions themselves said "agents": the literals won, so
  // nothing shipped wrong, but the contract described behaviour that never ran.
  // v2 wave 5: the route default is Sources. The old "You" landing slice is the
  // You home's own landing, and /app/settings/you redirects there.
  const routes = readFileSync(join(root, "src/contracts/client-routes.ts"), "utf8");
  assert.match(routes, /settingsSection: "sources"/);
  const routeStateSrc = readFileSync(join(root, "src/client/route-state.ts"), "utf8");
  assert.match(routeStateSrc, /settingsSection: "sources"/, "route-state.ts mirrors the definitions verbatim");

  const screen = readFileSync(join(root, "src/client/settings-screen.ts"), "utf8");
  assert.match(screen, /if \(!state\.setSeg \|\| !SET_SEG\.some\(\(\[k\]\) => k === state\.setSeg\)\)/);
  assert.match(screen, /routeDefinitions\?\.defaults\.settingsSection \|\| "sources"/);

  const router = readFileSync(join(root, "src/client/app/router.ts"), "utf8");
  assert.match(router, /routeDefinitions\(\)\?\.defaults\.settingsSection \|\| "sources"/);
  assert.match(router, /state\.setSeg = routeKey\(route\.section, options\.settingsSections, state\.setSeg \|\| defaultSettingsSection\(\)\)/, "a remembered/deep-linked segment is still honored — only the fallback default changed");
  assert.match(router, /route\.section = routeKey\(state\.setSeg, options\.settingsSections, defaultSettingsSection\(\)\)/);
});

// One quiet line of write-back state under the toggle. "Is this actually doing
// anything?" needs an answer; what is on the athlete's Garmin account is Garmin's to
// show, so the line names no activities, no counts and no ids.
test("the strength write-back toggle carries one quiet line of last-sent state", () => {
  const surface = loadSettingsSurface();
  const wm = { garmin_username: "athlete@example.com", garmin_export_strength: true };
  const base = { workingModel: wm, settings: {}, garminStatusHtml: "" };

  const never = surface.sourcesSliceHtml(base);
  assert.match(never, /Nothing sent yet/);

  const sent = surface.sourcesSliceHtml({
    ...base,
    lastExportAt: "2026-08-30T18:02:00Z",
    dates: { relTime: () => "2 days ago", absDate: (day) => `August 30, 2026 (${day})` },
  });
  assert.match(sent, /Last sent 2 days ago/);
  assert.doesNotMatch(sent, /Nothing sent yet/);
  assert.match(sent, /title="August 30, 2026 \(2026-08-30\)"/);
  // No counts, no Garmin ids — a settings line is not a tally of someone's account.
  assert.doesNotMatch(sent, /\d+ activit/);
});

test("settingsData carries the last write-back stamp through to the controllers", () => {
  const surface = loadSettingsSurface();
  assert.equal(surface.settingsData({ settings: {}, agents: [] }).garmin_last_export_at, null);
  assert.equal(
    surface.settingsData({ settings: {}, agents: [], garmin_last_export_at: "2026-08-30T18:02:00Z" })
      .garmin_last_export_at,
    "2026-08-30T18:02:00Z"
  );
});

test("the picture key card says which key is in use and what Google thinks of it", () => {
  const context = { Object, String, escHtml, escAttr };
  context.window = context;
  vm.runInNewContext(readFileSync(join(root, "public/js/settings-picture-key-client.js"), "utf8"), context);
  const pictureKey = context.CairnPictureKey;
  const card = (settings, ui) =>
    pictureKey.html({ secrets_encrypted_at_rest: true, ...settings }, ui);
  const saved = card({ gemini_api_key_source: "settings", gemini_key_state: "works" });
  assert.match(saved, /Using the key saved here\./);
  assert.match(saved, />Works\.</);
  assert.match(saved, /Replace key/);
  assert.match(saved, /Remove saved key/);
  assert.match(saved, /href="https:\/\/aistudio\.google\.com\/apikey" target="_blank" rel="noopener"/);
  assert.doesNotMatch(saved, /unencrypted|type="password"/);

  const env = card({ gemini_api_key_source: "env", gemini_key_state: "invalid" });
  assert.match(env, /Using the key from the server's file\.|Using the key from the server&#39;s file\./);
  assert.match(env, /Google says this key isn(&#39;|')t valid\./);
  assert.doesNotMatch(env, /Remove saved key/);

  const none = card({ gemini_api_key_source: "none", gemini_key_state: "unchecked" });
  assert.match(none, /No key yet/);
  assert.match(none, /Add key/);
  assert.doesNotMatch(none, /Not checked yet|Works/);

  assert.match(card({ gemini_api_key_source: "env", gemini_key_state: "unchecked" }), /Not checked yet/);

  const broken = card({ gemini_api_key_source: "settings", gemini_key_state: "unreadable" });
  assert.match(broken, /The saved key can(&#39;|')t be read; add it again\./);
  assert.match(broken, /Add key/);
  assert.match(broken, /Remove saved key/);

  const plain = card({ secrets_encrypted_at_rest: false, gemini_api_key_source: "none" });
  assert.match(plain, /stored unencrypted on this server/);

  const editing = card({ gemini_api_key_source: "settings" }, { open: "edit" });
  assert.match(editing, /id="pictureKeyInput" type="password" autocomplete="off"/);
  assert.match(editing, /Save and check/);
  assert.match(card({ gemini_api_key_source: "settings" }, { open: "remove" }), /Remove the saved key\?/);
  assert.match(card({}, { note: "<b>" }), /&lt;b&gt;/);
});
