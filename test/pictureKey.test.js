// The picture (Gemini) key: "Save and check" (POST /api/settings/picture-key), the
// verdict real picture calls leave behind, and what must never carry the key.
// Offline: a fake Google answers the googleapis URLs; only loopback is real.
import { test, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import { db } from "../dist/db.js";
import { api as router, apiErrorHandler } from "../dist/api.js";
import * as repo from "../dist/repo.js";
import {
  artCircuitOpen,
  forgetArtCircuitCache,
  noteArtFailure,
  OPEN_AFTER_CONSECUTIVE_FAILURES,
} from "../dist/artCircuit.js";
import { noteGeminiKeyAnswer, regenerateArt, requestArt, GEMINI_IMAGE_MODEL } from "../dist/art.js";
import { GEMINI_KEY_STATE_KEY } from "../dist/geminiKey.js";

const realFetch = globalThis.fetch;
const INVALID_BODY = JSON.stringify({
  error: {
    code: 400,
    status: "INVALID_ARGUMENT",
    message: "API key not valid. Please pass a valid API key.",
    details: [{ "@type": "type.googleapis.com/google.rpc.ErrorInfo", reason: "API_KEY_INVALID" }],
  },
});
const GOOD = "good-key-AIzaSECRET1";
const BAD = "bad-key-AIzaSECRET2";

let googleCalls = [];
let google = () => new Response("{}", { status: 200 });
globalThis.fetch = async (input, init) => {
  const url = String(input);
  if (url.startsWith("http://127.0.0.1")) return realFetch(input, init);
  assert.match(url, /^https:\/\/generativelanguage\.googleapis\.com\//);
  googleCalls.push({ url, headers: new Headers(init?.headers) });
  return google(url, init);
};

const logged = [];
for (const name of ["log", "info", "warn", "error", "debug"]) {
  const original = console[name].bind(console);
  console[name] = (...args) => {
    logged.push(args.map(String).join(" "));
    original(...args);
  };
}
for (const stream of [process.stdout, process.stderr]) {
  const write = stream.write.bind(stream);
  stream.write = (chunk, ...rest) => {
    logged.push(String(chunk));
    return write(chunk, ...rest);
  };
}

const app = express();
app.use(express.json());
app.use("/api", router);
app.use(apiErrorHandler);
const server = app.listen(0, "127.0.0.1");
await new Promise((resolve, reject) => server.once("listening", resolve).once("error", reject));
const base = () => `http://127.0.0.1:${server.address().port}/api`;
after(() => {
  server.close();
  globalThis.fetch = realFetch;
});

const saved = { ...process.env };
beforeEach(() => {
  delete process.env.GEMINI_API_KEY;
  delete process.env.GOOGLE_AI_KEY;
  delete process.env.CAIRN_SETTINGS_SECRET_KEY;
  if (saved.CAIRN_SETTINGS_SECRET_KEY) process.env.CAIRN_SETTINGS_SECRET_KEY = saved.CAIRN_SETTINGS_SECRET_KEY;
  db.prepare("DELETE FROM settings").run();
  db.prepare("DELETE FROM app_state").run();
  forgetArtCircuitCache();
  googleCalls = [];
  logged.length = 0;
  google = () => new Response("{}", { status: 200 });
});

const bodies = [];
async function call(path, method = "GET", body) {
  const res = await realFetch(base() + path, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
  });
  const text = await res.text();
  bodies.push(text);
  return { status: res.status, text, json: text ? JSON.parse(text) : null };
}
const saveKey = (key) => call("/settings/picture-key", "POST", { key });

function assertNowhere(...keys) {
  const rows = JSON.stringify([
    db.prepare("SELECT * FROM diagnostic_events").all(),
    db.prepare("SELECT * FROM app_state").all(),
  ]);
  for (const key of keys) {
    assert.ok(!bodies.join("\n").includes(key), "key in a response");
    assert.ok(!logged.join("\n").includes(key), "key in a log line");
    assert.ok(!rows.includes(key), "key in a diagnostics or app_state row");
    assert.ok(!googleCalls.some((c) => c.url.includes(key)), "key in a URL");
  }
}

test("a key Google accepts is stored, checked by header, and never echoed", async () => {
  const res = await saveKey(`  ${GOOD}  `);
  assert.equal(res.json.ok, true);
  assert.equal(res.json.result, "works");
  assert.equal(res.json.settings.gemini_key_state, "works");
  assert.equal(res.json.settings.gemini_api_key_source, "settings");
  assert.equal(repo.getGeminiApiKey(), GOOD);
  assert.equal(googleCalls[0].headers.get("x-goog-api-key"), GOOD);
  await call("/settings");
  await call("/diagnostics");
  assertNowhere(GOOD);
});

test("an invalid key never replaces the working one", async () => {
  await saveKey(GOOD);
  google = () => new Response(INVALID_BODY, { status: 400 });
  const res = await saveKey(BAD);
  assert.equal(res.json.ok, false);
  assert.equal(res.json.result, "invalid");
  assert.equal(res.json.settings.gemini_key_state, "works");
  assert.equal(repo.getGeminiApiKey(), GOOD);
  assertNowhere(GOOD, BAD);
});

test("an unreachable Google, or another answer, stores the key as not checked", async () => {
  for (const answer of [
    () => {
      throw new TypeError(`fetch failed ${GOOD}`);
    },
    () => new Response("upstream busy", { status: 503 }),
    () => new Response(JSON.stringify({ error: { code: 400, status: "INVALID_ARGUMENT" } }), { status: 400 }),
  ]) {
    db.prepare("DELETE FROM settings").run();
    google = answer;
    const res = await saveKey(GOOD);
    assert.equal(res.json.result, "unverified");
    assert.equal(res.json.settings.gemini_key_state, "unchecked");
    assert.equal(repo.getGeminiApiKey(), GOOD);
  }
  assertNowhere(GOOD);
});

test("something that cannot be a key is refused without a call, and a broken body is not logged", async () => {
  const res = await saveKey(`two words ${BAD}`);
  assert.equal(res.json.result, "malformed");
  const broken = await call("/settings/picture-key", "POST", `{"key":"${BAD}`);
  assert.ok(broken.status >= 400);
  assert.equal(googleCalls.length, 0);
  assert.equal(repo.getGeminiApiKey(), "");
  assertNowhere(BAD);
});

test("a stored new key opens the art circuit again and forgets failed attempts, queueing nothing", async () => {
  repo.setSettings({ art_enabled: true, gemini_api_key: BAD });
  google = () => new Response(INVALID_BODY, { status: 400 });
  assert.equal((await regenerateArt("food", "picture key porridge")).ok, false);
  assert.equal(requestArt("food", "picture key porridge"), false, "the failed key is parked");
  for (let i = 0; i < OPEN_AFTER_CONSECUTIVE_FAILURES; i++) noteArtFailure(GEMINI_IMAGE_MODEL, "400:X");
  assert.equal(artCircuitOpen(GEMINI_IMAGE_MODEL), true);
  assert.equal(repo.getSettings().gemini_key_state, "invalid", "a real failure is remembered");

  google = () => new Response("{}", { status: 200 });
  googleCalls = [];
  await saveKey(GOOD);
  assert.equal(artCircuitOpen(GEMINI_IMAGE_MODEL), false);
  assert.equal(repo.getSettings().gemini_key_state, "works");
  assert.equal(googleCalls.length, 1, "only the check itself: the backlog is not released");
  google = () => new Response("nope", { status: 500 });
  assert.equal(requestArt("food", "picture key porridge"), true, "the parked picture may be asked again");
  assertNowhere(GOOD, BAD);
});

test("only Google's reason marks the key, and only for the key still in use", () => {
  repo.setSettings({ gemini_api_key: GOOD });
  noteGeminiKeyAnswer(GOOD, false, JSON.stringify({ error: { status: "RESOURCE_EXHAUSTED" } }));
  assert.equal(repo.getSettings().gemini_key_state, "unchecked");
  noteGeminiKeyAnswer(BAD, false, INVALID_BODY);
  assert.equal(repo.getSettings().gemini_key_state, "unchecked");
  noteGeminiKeyAnswer(GOOD, false, INVALID_BODY);
  assert.equal(repo.getSettings().gemini_key_state, "invalid");
  assert.ok(!String(repo.getAppState(GEMINI_KEY_STATE_KEY)).includes("AIza"));
  noteGeminiKeyAnswer(GOOD, true);
  assert.equal(repo.getSettings().gemini_key_state, "works");
  repo.setSettings({ clear_gemini_api_key: true });
  assert.equal(repo.getSettings().gemini_key_state, "unchecked");
  assert.equal(repo.getSettings().gemini_api_key_source, "none");
});

test("a saved key that cannot be decrypted is said plainly, never swapped for the server's", async () => {
  process.env.CAIRN_SETTINGS_SECRET_KEY = "first-secret";
  await saveKey(GOOD);
  process.env.CAIRN_SETTINGS_SECRET_KEY = "another-secret";
  process.env.GEMINI_API_KEY = "server-file-key";
  db.prepare("UPDATE settings SET updated_at = datetime('now')").run();
  const { json } = await call("/settings");
  assert.equal(json.settings.gemini_key_state, "unreadable");
  assert.equal(json.settings.gemini_api_key_configured, false);
  assert.equal(repo.getGeminiApiKey(), "");
  repo.setSettings({ clear_gemini_api_key: true });
  assert.equal(repo.getGeminiApiKey(), "server-file-key");
  assertNowhere(GOOD, "server-file-key");
});
