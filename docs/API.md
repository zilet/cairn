# Cairn REST API index

> Generated from `src/api.ts` and `src/routes/*` by `scripts/gen-docs.mjs` — run `npm run docs:index` to refresh. Do not edit by hand.

All routes are mounted under **`/api`** (e.g. `GET /api/plan`). When `CAIRN_AUTH_TOKEN`
is set, owner routes require the token (`Authorization: Bearer …`, `X-Cairn-Token: …`, or
`?token=…` on the documented GET-only allowlist). `GET /api/health` remains public. Apple
Health's short-lived pairing exchange is public and passes through the instance-wide pre-auth limiter
when that limiter is enabled; its resulting credential is scoped only to `POST /api/health-metrics`.
The OAuth 2.1 doors an AI app signs in through for `/mcp` (`/.well-known/oauth-*`,
`/oauth/register`, `/oauth/authorize`, `/oauth/token`) live outside `/api`; see
[OPERATIONS.md](OPERATIONS.md) "Connect an AI app (MCP)".
See [DEPLOYMENT.md](DEPLOYMENT.md) and [SANDBOX.md](SANDBOX.md).

**441 routes** across 141 groups.

## `/activities`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/activities` |  |
| POST | `/api/activities` |  |
| DELETE | `/api/activities/:id` | Delete one hand-logged activity. A watch-imported row is refused (409), since the next sync would re-create it. |
| GET | `/api/activities/:id` | Single activity row (poll fallback for watching enrichment_status). |
| PATCH | `/api/activities/:id` | Correct a hand-logged activity: `{ type?, duration_min?, distance_km?, notes? }` (a log filed as "other", a wrong length). A watch-imported row is refused (409). |
| PUT | `/api/activities/:id/effort` | State how an activity felt, after the fact: `{ rpe: 1-10 \| null, note? }`. A run stated easy (rpe ≤ 4, the talk-test band) is no longer graded hard by the watch's intensity bars — the next morning's physiology still outranks it — and, with heart rate, files a talk-test observation on the HR model's calibration ladder. |
| GET | `/api/activities/:id/stream` | Live enrichment status for one activity (Server-Sent Events) — the SSE-first path the PWA uses instead of polling; snapshot then transitions, close on terminal. EventSource can't set headers, so the PWA reaches this with ?token=. |

## `/agent`

| Method | Path | Notes |
|---|---|---|
| POST | `/api/agent/run` | Draft a plan proposal from a free-text instruction (the Coach tab's DRAFT PLAN UPDATE + the Plan → Endurance "shape your running" composer). A durable background job by default — the PWA streams the evolving caption + reconnects across reloads, exactly like session-suggest / meal-plan; when bg ops are off it runs inline and returns the legacy body unchanged. draftCoachProposal owns the agent run + proposal persistence so both paths return byte-for-byte the same body. |

## `/agent-clis`

| Method | Path | Notes |
|---|---|---|
| POST | `/api/agent-clis/:name/install` |  |
| POST | `/api/agent-clis/:name/remove` | Remove one provider's CLI from the tools volume to free disk (its sign-in stays in HOME, so a later Install needs no new login). Polled on GET /agent-clis/update. |
| GET | `/api/agent-clis/update` |  |
| POST | `/api/agent-clis/update` | Backward-compatible bulk update: refresh only CLIs the user already installed; never turns a lean image back into an all-provider image. |

## `/agent-jobs`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/agent-jobs` | Durable agent jobs are the backgrounded heavy agentic ops. This mirrors the chat-turns surface: the PWA's kind-agnostic job runner can restore in-flight and queued work after reloads. Active (queued + running) jobs, oldest-first. `first_week` rides along (the same body as GET /api/welcome/first-week) so the boot's one job read also answers "is the welcome's week building / owed a notice?" without a request of its own. |
| GET | `/api/agent-jobs/:id` | One job's current state (poll fallback when SSE is unavailable). A `done` job includes job.result = the ref-hydrated contract body. |
| POST | `/api/agent-jobs/:id/cancel` | Stop a queued or running job (drops it / SIGKILLs the live subprocess). |
| GET | `/api/agent-jobs/:id/stream` | Live progress for one job (Server-Sent Events). An immediate `snapshot` (so a late subscriber / poll-fallback sees current state, with the result if already terminal), then every phase + the terminal event from the worker bus, then close. EventSource can't set headers, so the PWA reaches this with ?token=. |

## `/agent-stats`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/agent-stats` | Agent-run telemetry: ok-rate, per-agent reliability + median latency, and the recent raw attempts. An operator/health view — NOT a user-facing score. Optional ?recent=N (last N attempts) and ?days=N (window the roll-up). |

## `/agents`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/agents` | The agent list. Never waits on a cold CLI probe: a sign-in check still running after a short settle reads `login_checking: true` (ask again shortly), exactly as GET /settings. |
| GET | `/api/agents/:name/info` | Per-agent read-only visibility (subprocess probes — fetched lazily, not on every Settings open, and read off the event loop). Both return ok:false at HTTP 200, mirroring the rest of Cairn's designed failure signals. |
| GET | `/api/agents/:name/models` |  |
| POST | `/api/agents/:name/verify` | "Say hello": one tiny round-trip through the real spawn path for THIS agent only, no rotation. Always 200 — {ok:true, agent, ms} or {ok:false, agent, reason, message} with reason busy \| not_signed_in \| timeout \| failed \| not_installed (busy = retry, never a verdict). Success refreshes the cached login verdict (src/coachOps/welcome.ts). |

## `/apple-health`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/apple-health/config` | Public, non-secret install metadata. An install button is exposed only for a validated official iCloud URL or a same-origin signed .shortcut asset. |
| GET | `/api/apple-health/connections` | Owner-only list/status. Stored credential hashes are never selected here. |
| DELETE | `/api/apple-health/connections/:id` | Owner-only revocation of one Shortcut without rotating owner authentication. |
| POST | `/api/apple-health/pairing/exchange` | Shortcuts-only exchange. The code is high-entropy, expires after ten minutes, and is claimed atomically exactly once. The returned ingest token is shown in this response only and the Shortcut stores it locally. |
| POST | `/api/apple-health/pairings` | Owner-only mint of a short-lived, single-use pairing code. Pairing is disabled on auth-free instances: otherwise any network client could mint an ingest credential. Trusted-network instances retain the documented manual POST path. |

## `/art`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/art` | Cache hit -> the cached image, immutable-cached, ETag = asset key. The URL is versioned (`v=`) so immutable stays honest. Miss -> 204 immediately. An exercise miss first asks the starter picture pack (src/artStarter.ts): a figure for exactly this exercise is installed as a real asset and served, with no generation queued. Otherwise exercise misses never fire a name-only generate: they enqueue `exercise_art` (or produce from classifyMuscleGroup / detectImplement when no row exists). The generic movement-pattern stand-in is NEVER served here — it has its own URL (/art/generic, below), so the cache-first service worker can never file it as this exercise's picture. |
| GET | `/api/art/generic` | The visible stand-in while an exercise has no figure of its own: the starter pack's generic movement-pattern figure (a squat, a horizontal pull…), classified from the stored row (group, mode) or the deterministic name classifiers. The PWA layers it UNDER the real /api/art photo, which paints over it the moment a real figure exists. Its own URL is the whole design: the service worker's cache-first art layer keys on /api/art only, so a stand-in can never be cached as that exercise's real picture. A 204 (no-store) when the exercise already has — or the pack holds — a real figure, or when the generic image was never built. |
| GET | `/api/art/manifest` | Which PWA art queries already have a cached image, as "kind\|q" tokens. Not cached because readiness changes as the background queue produces images. |
| POST | `/api/art/regenerate` | Repair path for an image that came back wrong. Drops the parked failure, bumps `art_index.version`, and generates under a new pose-aware key with the richest prompt we can build. A repeat within 60s or while a regen is in flight returns {ok:true, regenerated:false, reason}. Designed-failure convention: {ok:false} at HTTP 200 when generation is unavailable. |
| GET | `/api/art/state` | The boot read: ready tokens + enabled + exercise versions in one call (the two routes above stay for older clients). Not cached — readiness and versions move as the background queue draws. |
| GET | `/api/art/stats` | Artwork spend telemetry: estimated Gemini cost since art was last enabled, all-time totals, generations avoided via semantic reuse, and cache size. Also returns `health`: when art last rendered, failures in the last 7 days, the last upstream error code, and whether the circuit breaker has paused generation. |
| GET | `/api/art/versions` | Current exercise art versions, keyed like the PWA token (`exercise\|Name`). Optional `?q=a,b,c` (≤200 names, each ≤120 chars) returns only those; with no `q`, the most recently used 500 rows. Fetched once at boot and kept in memory. |
| POST | `/api/art/warm` | Warm the art cache: enqueue generation for everything the PWA will ask for. Safe no-op when generation is unavailable. Exercises go through the context-aware producer, never a name-only prompt. |

## `/auth`

| Method | Path | Notes |
|---|---|---|
| DELETE | `/api/auth/calendar-link` | Retire the calendar link: every subscribed calendar stops updating. |
| POST | `/api/auth/calendar-link` | Signed in → `{url}`: the calendar subscription link (`/api/plan.ics?feed=…`). The same link every time until it is reset, so subscribing on a second device never cuts off the first calendar. |
| GET | `/api/auth/devices` | Every signed-in browser (this one marked `current`), newest activity first. Each other device carries `revoke_removes_passkeys` — the passkeys signing it out also removes — and `revoke_disconnects_apps` — the AI apps it connected, which signing it out from here disconnects; the list carries `revoke_others_removes_passkeys` and `revoke_others_disconnects_apps` for "Sign out other devices", so both confirm sheets name them before anything is removed. Signing THIS device out removes neither ([]). |
| DELETE | `/api/auth/devices/:id` | Sign a device out. Another device loses every passkey it could still hold (bound to it, added by it, or last used by it) and every AI app it connected; this one keeps both and is signed out. |
| PATCH | `/api/auth/devices/:id` | Rename a device ({name}, at most 60 characters). |
| POST | `/api/auth/devices/revoke-others` | Sign out every device but the one asking, remove every passkey not bound to it (unbound ones too) or that another device added or last used, and disconnect every AI app one of those devices connected. |
| POST | `/api/auth/logout` | Unauthenticated door (src/auth.ts SIGN_IN_DOORS): ends only the session this request carries. A cookie-carrying logout must come from this origin, like any cookie write. |
| GET | `/api/auth/mcp-clients` | Every live connection, most recently used first. Never a key. |
| POST | `/api/auth/mcp-clients` | {name} → a new per-app key, shown this once. A key made from a signed-in device remembers it: revoking that device from another one disconnects the key too. |
| DELETE | `/api/auth/mcp-clients/:id` | Revoke one connection: a key stops working at once; an OAuth app loses its tokens. |
| POST | `/api/auth/pair` | Unauthenticated door, failure-limited: a live pairing code → a new device session cookie. A browser that is already signed in keeps its session and leaves the code unspent. |
| POST | `/api/auth/pairing-codes` | Signed in (master or session) → {code:"XXXX-XXXX", expires_at}: single use, ten minutes. |
| GET | `/api/auth/passkeys` | Registered passkeys: names, dates, and public credential IDs (never key material), plus rp_id/user_id so Settings -> Devices can sync removals via the WebAuthn Signal API. |
| DELETE | `/api/auth/passkeys/:id` | Remove a passkey; it can no longer sign anything in. |
| POST | `/api/auth/passkeys/login/options` | Unauthenticated door. Discoverable credentials: no allow-list, so this reveals nothing about which passkeys exist. |
| POST | `/api/auth/passkeys/login/verify` | Unauthenticated door: a verified assertion signs this browser in as a new device. |
| POST | `/api/auth/passkeys/register/options` | Signed in → WebAuthn creation options (discoverable credential, 5-minute single-use challenge). |
| POST | `/api/auth/passkeys/register/verify` | Verify the attestation and store the passkey, bound to the device that asked. |
| POST | `/api/auth/resource-link` | Signed in → `{url}`: the same path with a `?sig=` that opens it for two minutes (thirty seconds after first use), and only it. For a report in a new tab, a file, a download — an installed iOS app opens those in Safari, which never carries this app's cookie. |
| POST | `/api/auth/session` | Bearer master token → this browser's device session cookie. A browser that already carries a live session gets THAT session back (no new row): a page load that raced two exchanges, or a sign-in screen opened over a session that was fine, never piles up a second "Chrome on Mac". A session alone never mints a new one. |
| GET | `/api/auth/status` | How this request was let in (master / session / open) and, for a session, its device. |

## `/beliefs`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/beliefs` | One calm, grouped list over learned models / felt-signal correlations / personal-response modifiers, each row in athlete voice with evidence in words (never a number) and a dispute affordance. Active directives already render in Connections — linked, not duplicated. |
| PUT | `/api/beliefs/:id` | "That's not right" / restore. Never a one-tap inversion — only active\|disputed. 404 on an id that resolves to no row after the write (a malformed/unknown id). |

## `/blood-pressure`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/blood-pressure` | A BP reading is point-in-time, not a profile field: home cuffs, MyChart vitals and clinic readings all land as dated observations that also project into the marker history as Systolic BP / Diastolic BP / Pulse. |
| POST | `/api/blood-pressure` |  |
| DELETE | `/api/blood-pressure/:id` |  |

## `/body-metrics`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/body-metrics` | The measurements list + latest reading + derived indicators + per-site trends, in one composed payload the PWA renders directly. `?days=` bounds the window; `?unit=cm` re-expresses circumferences + trends in centimeters (storage stays in). |
| POST | `/api/body-metrics` | Log a measuring session. Body carries any subset of the sites (inches by default; pass unit:"cm" to log centimeters), plus an optional note/source and — for convenience — height_in (routed to the profile so BMI / body-fat light up from the same call; it follows the same unit). Impossible values are rejected; unusual-but-possible values return a warning and remain loggable. |
| DELETE | `/api/body-metrics/:id` |  |
| GET | `/api/body-metrics/:id` | Single-row read — 200 + null on absence (the PWA api() helper resolves to the body regardless of status, so a 404 error-object would read as a truthy hit). |
| PUT | `/api/body-metrics/:id` |  |
| POST | `/api/body-metrics/log` | Agentic capture parity with the chat `log_measurement` action, exposed on REST too: "waist 34, chest 42" style free-field body → one clean logged session. |
| GET | `/api/body-metrics/trends` | Per-site least-squares trends (plain-language + sparkline points), null-safe. |

## `/bodyweight`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/bodyweight` |  |
| POST | `/api/bodyweight` |  |

## `/brain`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/brain/changes` | The Changes feed: what the team changed, why, how it went, and the server-owned Undo, grouped by day (src/domain/brain/changes-feed.ts). `since_seen` is the Today line's count — the team's changes since the athlete last opened the feed. |
| POST | `/api/brain/changes/seen` | The athlete opened the feed. `through` (the read's `seen_through`) keeps a change that landed after the read still new; the marker never moves backwards. |
| GET | `/api/brain/decisions` | Carries `user_explanation` — the conductor's own athlete-facing sentence, which the case conference has always written and nothing has ever read. |
| POST | `/api/brain/decisions/:id/revert` |  |
| GET | `/api/brain/decisions/waiting` | Decisions still waiting on the athlete, ACROSS domains, each with the conference's own sentence. Cross-domain on purpose: the Plan tab's forward note is scoped to training/recovery, so a conference about labs or fuelling has nowhere else to land. |

## `/brain-diagnostics`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/brain-diagnostics` |  |

## `/calendar`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/calendar` |  |

## `/calibration`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/calibration/status` | CALIBRATION — how well-anchored the numbers steering training actually are, plus any test worth suggesting right now. Freshness words and prose only: no counts, no scores, and nothing here gates a session. Quiet by construction — an athlete with nothing calibrated reads {status:{items:[]}, due:[]}. |

## `/cardio`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/cardio` | The day's logged cardio efforts (hydrated with Garmin zones/pace). [] when none. |

## `/chat`

| Method | Path | Notes |
|---|---|---|
| DELETE | `/api/chat` | "Clear" archives rather than deletes (repo.clearChat -> archiveChat): chat is part of the user's history/export, so nothing is hard-deleted anymore. |
| GET | `/api/chat` | Each assistant message carries `receipts` — the changes that landed that turn, re-read against the ledger so an Undo pressed since reads as undone (src/repo/change-receipt.ts). `?surface=ask` answers Ask's fan-in instead: `responses` keyed by the path each of its opening reads asks with — the thread itself and the composer's meal context. |
| POST | `/api/chat` | Chat is now a DURABLE, non-blocking turn (see src/chatTurns.ts): we persist the user message + a chat_turn and hand it to the serial worker, returning at once. The PWA streams progress over GET /api/chat/turns/:id/stream and rebuilds the in-flight + queued thread from GET /api/chat/turns on (re)load — so a follow-up queued mid-think, or a turn interrupted by navigation/reload/restart, survives. |
| POST | `/api/chat/reset` | "Fresh start": ARCHIVE the live conversation immediately (so the composer is usable at once — no blocking on the agent), then distill durable facts from the pre-archive history into memory in the BACKGROUND as a chat_distill job. The PWA settles a "remembered" pill when the job lands; a message typed during the distill just queues as a normal chat turn (archive-before-enqueue keeps the ordering). This always queues: resetting chat never waits on a coaching CLI. |
| GET | `/api/chat/search` | Read-only history: browse past conversations (archived by "fresh start") and search across everything. These never mutate — nothing is hard-deleted. |
| GET | `/api/chat/sessions` |  |
| GET | `/api/chat/sessions/:sessionId` |  |
| GET | `/api/chat/turns` | Active (queued + running) turns, oldest-first — the PWA reconstructs the live in-flight + queued thread from this on every (re)load (durable across restarts). |
| GET | `/api/chat/turns/:id` | One turn's current state (poll fallback when SSE is unavailable). Carries the reply prose streamed so far so a poll-driven client fills the bubble live too. |
| POST | `/api/chat/turns/:id/cancel` | Stop a queued or running turn (drops it / SIGKILLs the live subprocess). |
| GET | `/api/chat/turns/:id/stream` | Live progress for one turn (Server-Sent Events). Sends an immediate snapshot (so a late subscriber / poll-fallback sees current state), then forwards every phase + the terminal event from the worker bus, then closes. A keepalive comment holds the connection through proxies. EventSource can't set headers, so the PWA reaches this with ?token= (withToken) when auth is on. |

## `/chat-images`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/chat-images/:name` | Serve a chat-attached photo back to the PWA. Filename is locked to the UUID.ext shape we generate below, so no traversal / no serving arbitrary files. |

## `/checkins`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/checkins` |  |
| POST | `/api/checkins` | All fields optional; mood/energy/sleep_feel/soreness are clamped to 1-5 in the repo. GET /checkins?date= returns the latest for that date (or null); GET /checkins (no date) lists recent. |

## `/coach`

| Method | Path | Notes |
|---|---|---|
| POST | `/api/coach/mealplan` | Draft a goal-aware weekly meal plan, then run a bounded self-critique verify pass against the lean-safe / longevity floors before persisting (see coachOps.draftMealPlan). The persisted plan is the verified draft; `verified` carries the "checked against your floors" signal. Verify fails open. |

## `/coaching-focus`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/coaching-focus` | THE CONDUCTOR: one sequenced whole-picture focus (lead + parallel + later + connections + a batched retest) across training, running, DEXA, health, nutrition and recovery. Pull/on-demand; the surface leads with this instead of a card flood. |

## `/context-effect`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/context-effect` |  |

## `/context-events`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/context-events` |  |
| POST | `/api/context-events` |  |
| DELETE | `/api/context-events/:id` |  |
| PUT | `/api/context-events/:id` |  |
| POST | `/api/context-events/:id/resolve` | Close a context event as healed/over (one-tap resolve) without hard-deleting it — it stays on the timeline and in exports but stops gating the day-read/conductor. |

## `/context-tags`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/context-tags` |  |
| POST | `/api/context-tags/toggle` | Tap = tag today, tap again = untag (archives the row). Body: { key, date? }. |
| GET | `/api/context-tags/vocab` | The vocabulary itself (travel/drinks/rough sleep/work crunch/feeling off). The vocabulary plus what each tag changes (src/repo/context-tag-effects.ts), so the Today sheet can say it in one plain sentence per tag. |

## `/daily-session`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/daily-session` | Read the durable composition the athlete accepted for a day. Agent suggestions remain preview-only until the explicit prepare call below writes this snapshot. |
| GET | `/api/daily-session/decision` | The deterministic decision envelope (Stage 2) — an explainable, reproducible read of what KIND of day today is, the movement/muscle envelope, caps, and the reason codes behind them, BEFORE any agent composes. Synchronous + agent-free. The same bounded snapshot yields the same envelope + input_fingerprint. Recorded best-effort for observability; a record failure never fails the read. |
| POST | `/api/daily-session/discard` | Discard an accidental EMPTY session for a date: the active composition is superseded and its zero-set session row deleted, so the date is free again. expected_active_id (required) is the composition the caller read. A started session is refused as the daily_session_locked CONFLICT with its `owner`; a moved composition is daily_session_changed with the owner as it now stands — logged work is never deleted. |
| DELETE | `/api/daily-session/items` | Remove an unlogged mid-session addition from today's active daily session (supports Undo and card remove buttons without disturbing the rest of the session). |
| POST | `/api/daily-session/items` | Append one or more strength items onto today's active daily session without replacing it or mutating the weekly plan. Works on already-started sessions. |
| GET | `/api/daily-session/outcome` | Stage 4 — the post-session outcome reconciliation for a date: what was suggested vs what was actually trained (completed / substituted / skipped / reordered), progression evidence, feedback, and the adherence-neutral reason codes + confounders. Deterministic, agent-free. null (200) when the date has no reconciled daily-session composition. |
| POST | `/api/daily-session/prepare` | Prepare (or explicitly replace) today's durable session without mutating the weekly plan. Plan sources snapshot a plan day; agent_suggest resolves a completed canonical job; athlete_override snapshots a user-authored payload. expected_active_id is assertion-only: it returns the matching active snapshot and bound session without creating/replacing anything. Different replacements stop once logging begins; exact retries remain safe. A request with no replace, fingerprint or expected_active_id is an OPEN and never conflicts: a date with a session answers with it. Every ownership conflict carries the `owner` to open: expected_active_id = owner.daily_session_id, or a plain prepare when that is null. |
| GET | `/api/daily-session/preview` | Read-only, authoritative candidate shown immediately before Start. This is built by the same adaptive seam prepare persists and never records a decision or creates a workout session.  A date with no weekly template day has nothing to preview — the ordinary case on a rest/unplanned day, and the PWA asks on EVERY Today render. That absence answers `200 + null` like every other single-row read here; 400 is reserved for malformed input (a bad date or constraint). Memoized on the response freshness key; a malformed request (400) is never remembered. |

## `/day-record`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/day-record` | Any day that is not today, read-only (v2 wave 7: Today is Home). A past day is its record (the session, runs and rides, the food summary, a weigh-in, the day read that stood); a future day is its preview (the planned lift and run, and what is already known to shape it). Composed from the existing reads in src/domain/today/day-record.ts; changes nothing. ?date=YYYY-MM-DD is required. |

## `/dexa-targeting`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/dexa-targeting` | DEXA-driven targeting: the body scan's regional read → concrete training + nutrition targets, each with a "path to your next scan". {available:false} w/o DEXA. |

## `/diagnostics`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/diagnostics` | Local operator issue pulse: current-build browser/API/MCP/process/scheduler and worker failures, release-scoped history plus a marked current-build subset, product latency, separately counted internal telemetry, and enforceable caps. |

## `/directives`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/directives` | Active cross-domain directives (?all=1 includes resolved/dismissed). Each row carries a freshness verdict (acute / age_days / stale) anchored to the marker's real reading date, so the PWA can stop surfacing a stale acute finding (e.g. a 2-week-old hs-CRP) as a current training/nutrition shaper while chronic findings stay put. |
| PUT | `/api/directives/:id` | User-controlled status flip (the review side of propose-review-apply). This is feedback memory, not just a hide: a Done ('resolved') on a reading that still stands comes back ACKNOWLEDGED — still in effect for coaching, no longer a new item — and a Dismiss suppresses equivalent future advice until the relevant marker changes enough. Nothing auto-applies. 400 on a bad status, 404 on an unknown id. |
| POST | `/api/directives/derive` | Re-run the deterministic propagation engine over the latest markers. |

## `/endurance-goal`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/endurance-goal` | The endurance OBJECTIVE (v37), computed (race timing/phase derived). null = unset. SET it via PUT /api/profile { endurance_goal: {…} } (or null to clear). |

## `/endurance-prs`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/endurance-prs` | Endurance PRs (v35): best efforts from the logged cardio (longest distance / duration + fastest pace at standard distances). ?type=run\|ride filters. Plain numbers, never a score. The strength analogue is the est-1RM in /progress. |

## `/evidence`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/evidence` | Make a directive's citation INSPECTABLE: the cited evidence behind ONE marker, projected to the verifiable fields { claim, source_title, source_url, body, confidence, retrieved_at }. Reads the cache only (never the network), so it works with research disabled; evidence:[] when research never ran for it. |
| GET | `/api/evidence/summary` | Make cached evidence DISCOVERABLE (F1): the per-marker counts so a directive / marker view can show "see the evidence (N)" without an N-fetch fan-out, plus a total and whether research is on. Reads the cache only (never the network). |

## `/exercise`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/exercise/:name` | The cached how-to explanation rides along (`explanation`, `explanation_stale`) so the sheet paints the real cues on open; generation stays on POST …/explanation. |
| GET | `/api/exercise/:name/explanation` |  |
| POST | `/api/exercise/:name/explanation` |  |

## `/exercise-guides`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/exercise-guides/:name` | Single-row lookup: 200 + null on absence (never 404 — the PWA's api() helper resolves to the body regardless of status, so a 404 error object would read as a truthy hit). |
| POST | `/api/exercise-guides/attach` | Confirm a suggestion by hand, or drop a link that reads wrong. |
| POST | `/api/exercise-guides/detach` |  |
| GET | `/api/exercise-guides/image/:guideId/:index` | One demonstration photo, cache-first and fetched on demand the first time it is viewed. 204 on anything missing — an unknown guide, no network, a non-image response — so the sheet quietly renders its steps without a picture. Mirrors the generated-art route: long immutable cache, nosniff, query-token auth (an <img> cannot set a header). |
| POST | `/api/exercise-guides/import` | Import (or refresh) the dataset and re-run matching. Long-ish but bounded — the ~1 MB metadata only; photos come later, lazily, per movement. ok:false at 200 is the designed failure signal (offline, GitHub down), not an HTTP error. |
| GET | `/api/exercise-guides/status` | The optional instructional layer: step-by-step text, muscles, equipment and two demonstration photos per movement. Nothing is fetched until the athlete asks, and every read is absence-tolerant — an un-imported library reads as "no guide", never as an error. LITERAL paths are registered BEFORE /exercise-guides/:name so "status"/"import"/"image" can never be read as an exercise name. |
| GET | `/api/exercise-guides/suggestions` | The low-confidence name matches waiting on a human yes/no. Never auto-applied: the dataset has 21 "bench press" rows, so a guess would put the wrong photos on the wrong lift. |

## `/exercises`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/exercises` |  |
| POST | `/api/exercises` | Upsert by name: creates the exercise (with mode/muscle_group) or updates the provided fields on an existing one. Returns the exercise row. |
| PUT | `/api/exercises/:id` |  |
| DELETE | `/api/exercises/:name` | Delete an exercise by name. Returns 200 with ok:false (not an HTTP error) when it's still referenced by a plan or logged sets — a designed, recoverable state the PWA surfaces as a gentle reason, mirroring the swap/skip failure signal. |
| GET | `/api/exercises/aliases` | Exercise-name reconciliation (movement de-duplication) — the canon counterpart to /markers/reconcile. GET lists the learned variant→canonical aliases; POST runs the agentic reconciler over the distinct exercise names, tidying descriptive/duplicate titles ("DB bench"/"Dumbbell bench press") into clean reusable canonical names and profiling muscle groups. The deterministic exercise-canon normalizer is always on; this learns the long tail. Synchronous like the marker reconcile — ok:false at 200 is the designed failure signal. Never changes logged numbers — only the series merge. |
| POST | `/api/exercises/dedupe` | One row per movement, across the whole catalog: fold exercises that share a movement key into the member with the most logged sets, and repoint any alias whose canonical names a row that no longer exists. A bare call only REPORTS the plan; the fold — which deletes rows — needs an explicit `apply: true`, mirroring POST /api/health-docs/dedupe. Idempotent, so it is safe to re-run whenever the catalog has drifted. Migration 103 ran the same repair once, through its frozen snapshot, together with the one-time corrections that catalog needed. |
| POST | `/api/exercises/merge` | Merge duplicate exercises explicitly: repoint logged sets + plan items from `from` into `into`, then remove the now-empty `from` exercise. ok:false when `into` does not exist (guard; nothing is changed). |
| POST | `/api/exercises/reconcile-groups` | Reconcile exercise muscle groups using the deterministic canonicalizer. Useful after importing/creating older exercises with blank or legacy groups. |
| POST | `/api/exercises/reconcile-names` |  |

## `/export`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/export` |  |
| GET | `/api/export/db` |  |

## `/family`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/family` |  |
| POST | `/api/family` |  |
| DELETE | `/api/family/:id` |  |
| PUT | `/api/family/:id` |  |

## `/feedback`

| Method | Path | Notes |
|---|---|---|
| POST | `/api/feedback` | Forward feedback to the configured service, or hand back a prefilled GitHub issue URL the browser opens instead (nothing leaves the instance without a service). |
| GET | `/api/feedback/preview` | The anonymous diagnostics snapshot "Include anonymous diagnostics" would attach — exactly what the feedback sheet previews — and where a message would go. |

## `/food-notes`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/food-notes` |  |
| POST | `/api/food-notes` | Optional `date` (YYYY-MM-DD local day) backdates the entry — "I remembered last night's dinner" — and optional `eaten_at` ("HH:MM", 24-hour local) states when it was eaten. Both omitted keeps the old behavior exactly: today, no time. A date in the future or a malformed time is a 400 with the reason, never a silent fallback to today (which would file the meal on the wrong day). |
| DELETE | `/api/food-notes/:id` |  |
| GET | `/api/food-notes/:id` | Single food note row, hydrated (poll fallback for watching enrichment_status). |
| PUT | `/api/food-notes/:id` | Manual correction of a logged food note (fix a macro, rename it, change the meal slot, move it to the day it was actually eaten, "I changed my mind"). Stamps enrichment terminal so it isn't re-clobbered. 404 on unknown id.  `date` moves the entry to another local day and `eaten_at` corrects the stated time (send it blank to unstate a time). Omitting either leaves it alone, so correcting a macro never restamps the clock. Same strict validation as the POST.  `ingredients` replaces the meal's ingredient rows (foodCapture.ts row shape, plus an optional numeric `grams` per row): add a row, drop a row, change grams — the totals are recomputed from the rows deterministically, in this one call, with no agent turn. An edit to the estimate (rows, items, summary, any macro) locks the note against a late enrichment pass (`person_edited_at`); moving the slot, day or time locks nothing. An empty `ingredients` list clears the rows and keeps the meal totals. With `ingredients`, the response carries `ingredient_edit` — what the totals could and could not follow, with `words` to say when a row's amount changed but the total could not move with it. |
| GET | `/api/food-notes/:id/stream` | Live enrichment status for one food note (Server-Sent Events) — the SSE-first path the PWA uses instead of polling; snapshot then transitions, close on terminal. EventSource can't set headers, so the PWA reaches this with ?token=. |

## `/frequent-foods`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/frequent-foods` | One-tap "frequents": the foods most often logged near a time of day (±2h), most-frequent first (max 8), with macros carried from the latest occurrence when present. ?hour= overrides the server clock (the PWA passes the device hour so frequents match the user's local time-of-day, not UTC). |

## `/fuel`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/fuel/ideas` | Up to three deterministic ideas for the rest of the day from what the athlete eats again and again, each sized as ONE meal of the room left (never sized up), inside the observed band, protein first (src/repo/fuel-ideas.ts). Ideas, not a plan: nothing is logged or drafted, and no agent turn runs. ?hour= is the device's local hour (the meals still ahead, and what is usually eaten now); ?exclude=key,key skips ideas already shown ("Another idea"); ?date= overrides today. |

## `/garmin`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/garmin/activities` |  |
| POST | `/api/garmin/activities` |  |
| POST | `/api/garmin/check` | The PWA came to the foreground: has the watch sent something Cairn has not stored? One Garmin list call, and a two-day pass only when the answer is yes (see requestGarminLightCheck). The SERVER holds the floor — at most one check per five minutes, an hour's rest after a failure — so a phone flicked open and shut all day costs nothing. Answers at once; any pass it starts lands in the background. |
| GET | `/api/garmin/daily` | `raw_json` (device wire payload, ~57 KB/row) is dropped by default; `?raw=1` includes it. Nothing on the read side uses it — only ingest writes it. |
| POST | `/api/garmin/daily` |  |
| POST | `/api/garmin/export-backfill` | Send FINISHED Cairn strength sessions from before the 7-day sync window back to Garmin. Dry run unless {apply:true}: the preview says what each session would do and which lifts the FIT catalog cannot place, and nothing is written or queued. Applying enqueues ordinary garmin_export jobs, oldest first, on the serial queue. |
| POST | `/api/garmin/reconcile` | Reconcile synced Garmin strength activities into the day's Cairn session: the deterministic physiology merge runs now; the agentic narrative/extrapolation is queued on the serial enrichment queue. {date} for one day, else {days} window. |
| GET | `/api/garmin/sources` |  |
| POST | `/api/garmin/sources` |  |
| GET | `/api/garmin/summary` |  |
| POST | `/api/garmin/sync` | A sync is a few dozen Garmin Connect round trips (15 s typical, 50 s at worst), so the request does not wait for it: it answers at once with the background job, and the PWA follows GET /api/agent-jobs/:id to the job's `done`, whose result is the body this route used to return. A second POST while a sync is queued or running gets the SAME job (`joined: true`), never a second pull. MCP sync_garmin still waits for the result, and joins a sync already in progress. |
| GET | `/api/garmin/unreconciled` | Synced Garmin strength activities not yet linked to a Cairn session — the watch logged a lift Cairn doesn't know about. Drives the calm "reconcile?" Today card; [] when Garmin isn't configured (no rows). Reconciling (POST /garmin/reconcile) clears the list. |

## `/goal`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/goal` |  |

## `/goal-checkin`

| Method | Path | Notes |
|---|---|---|
| POST | `/api/goal-checkin/confirm` | Gentle goal check-in (you-drive): confirm restarts the ~3-month stable clock; dismiss starts the cooldown. Neither changes the goal — that's the profile flow. |
| POST | `/api/goal-checkin/dismiss` |  |

## `/goal-reviews`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/goal-reviews` |  |
| GET | `/api/goal-reviews/:id` |  |
| POST | `/api/goal-reviews/:id/review` |  |

## `/guidelines`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/guidelines` | Trusted clinical-guideline statements (offline pack) for a marker, or the whole set. |

## `/health`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/health` | Liveness only: process identity, exact build provenance and the app shell it serves. It deliberately does not probe optional coaching CLIs or other external providers. |
| GET | `/api/health/data-coverage` | Your data: what Cairn reads about you, one row per source (labs, scans, visit notes, Garmin, Apple Health, body) with its coverage and freshness in plain words, then at most two gaps where more data would most sharpen the reads (the evidence-wanted line, no panel on file, no wearable or a quiet one, a warranted never-measured workup). Pull, never push; read-only. Under /health, so it is no-store like the records it reads. |
| GET | `/api/health/doctor-loop` | Doctor-loop read: missing-workup recommendations plus lab/DEXA retest attention rows derived through the adaptive attention engine. Informational, not medical advice. READ-ONLY by default (like /health/next-checkup): the nightly scheduler op owns the attention-schedule refresh, so a passive PWA/tool open never triggers the write pass. Pass ?refresh=1 to force a fresh deterministic pass. |
| GET | `/api/health/doctor-packet` | Export-ready doctor packet: current prioritized health focus, active directives, doctor-loop retest/missing-workup plan, PREVENT cardiovascular-risk read, and latest intervention-outcome annotations. Informational, not medical advice. |
| GET | `/api/health/evidence-wanted` | Evidence wanted: at most ONE calm line naming the overdue recheck or rescan the team would find useful (an overdue doctor-loop follow-up, an aged body-composition scan, or an off reading past its own marker's validity window), else item:null. Pull, never push — it waits on the page and nothing notifies. Read-only. |
| GET | `/api/health/focus` | The elite-coach synthesis layer: the deterministic TIERED focus (priorities, not a flat directive flood) + the latest cached agentic health-story narrative. Both informational, no scores. The narrative is regenerated via POST below. |
| GET | `/api/health/markers` |  |
| GET | `/api/health/next-checkup` | Next-checkup read: the athlete-facing composition over the doctor-loop — rechecks whose window is open/opening, visible follow-through on active supplements & directives (target marker + trend + recheck state), and a deterministic prep list (ordered labs, what to bring, what to ask). Informational, not medical advice; no scores. The read is READ-ONLY by default: the nightly scheduler op owns the attention-schedule refresh, so a PWA open never triggers the write pass. Pass ?refresh=1 to force a fresh deterministic pass (kept for tools / a manual refresh). |
| GET | `/api/health/outcomes` | Intervention -> outcome annotations: compare follow-up marker readings against the directive/intervention anchor that created the follow-up. Directional only: this never claims causation and never auto-resolves or escalates a directive. |
| POST | `/api/health/outcomes/record` | Explicitly persist the outcome read into the quiet insight stream + learning memory. Kept POST-only so a read of the page/tool cannot create memories. |
| GET | `/api/health/review` | Latest review or null — a soft lookup like /sessions?date= (200 + null on absence, never 404): "no review yet" is a normal state the PWA renders. |
| POST | `/api/health/review` | Run a fresh whole-picture health review via the shared agent rotation. Like the meal swap, ok:false at status 200 is the designed failure signal when the agent returns garbage (addHealthReview rejects the shape). |
| GET | `/api/health/risk` |  |
| GET | `/api/health/standing` | Pull-based health standing: a descriptive, visual-friendly orientation read. Percentiles are real reference comparisons where a trustworthy curve exists (e.g. VO2max / body composition), and the "signal age" is a plain-language synthesis, not a 0-100 score or medical diagnosis. |
| GET | `/api/health/synthesis` | The cached synthesis carries a `stale` flag so the PWA can offer a calm "refresh this read" affordance when newer labs/training have drifted past it. |
| POST | `/api/health/synthesis` |  |
| GET | `/api/health/visit-questions` | Visit questions: calm questions proposed for the next visit — one per doctor-loop follow-up due now or opening soon, a couple of worth-adding workups, and any clinical ask the team is holding for a doctor. The athlete's edited list is never stored; it travels with the packet request (?questions= on /health-report*). READ-ONLY by default; ?refresh=1 runs the deterministic attention pass first. |

## `/health-docs`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/health-docs` |  |
| POST | `/api/health-docs` |  |
| DELETE | `/api/health-docs/:id` |  |
| GET | `/api/health-docs/:id` | Single row (poll fallback for watching enrichment_status). |
| PUT | `/api/health-docs/:id` |  |
| POST | `/api/health-docs/:id/arrival/dismiss` | Dismiss a result-arrival card on Today across devices without hiding the record from You or Records. |
| POST | `/api/health-docs/:id/confirm` | Confirm a pending_confirm lab paste — the chat propose→apply gate for a bulk panel. When a transcriber is reachable it flips the draft into the completeness-first, Claude-first health ingest (the same path the paste box uses); otherwise it commits the chat agent's inline markers directly. Nothing writes to Health until this fires. |
| GET | `/api/health-docs/:id/dicom/instances/:instanceId/file` |  |
| GET | `/api/health-docs/:id/dicom/instances/:instanceId/frames/:frame` |  |
| GET | `/api/health-docs/:id/dicom/manifest` |  |
| GET | `/api/health-docs/:id/file` | Stream the original file. Only raster images / PDF are served inline. |
| POST | `/api/health-docs/:id/imaging-analyze` |  |
| POST | `/api/health-docs/:id/imaging-confirm` |  |
| PUT | `/api/health-docs/:id/imaging-details` |  |
| POST | `/api/health-docs/:id/imaging-files` |  |
| GET | `/api/health-docs/:id/imaging-files/:fileId` |  |
| PUT | `/api/health-docs/:id/imaging-recommendations/:recommendationId/status` |  |
| POST | `/api/health-docs/:id/link-note` | Link a clinician reading or visit note document to an imaging study (Layer 2). |
| POST | `/api/health-docs/:id/reanalyze` | Re-run the agentic scan over a document's original file. |
| GET | `/api/health-docs/:id/stream` | Live enrichment status for one health document (Server-Sent Events) — the SSE-first path the PWA uses instead of polling; snapshot then transitions, close on terminal. getHealthDocument returns the PUBLIC shape (never the raw file_path). EventSource can't set headers, so the PWA reaches this with ?token=. |
| GET | `/api/health-docs/arrival` | The latest processed health-document arrival (or a specific ?document=<id>), with marker deltas, 3-layer imaging context, DEXA comparison, and follow-up links. ?today=1 returns today's un-dismissed arrival only. |
| POST | `/api/health-docs/dedupe` | One panel per draw date, across the whole record set: fold records that carry the same draw (same date, agreeing readings) into one. A bare call only REPORTS the plan; the fold — which deletes twin records, and the file of an identical second upload — needs an explicit `apply: true`. Ingest runs the same fold scoped to its own upload.  `judge: true` (a dry run only) is the Records screen's check: an agent first judges every unjudged imaging near-twin, which is slow, so it answers with a queued job (`health_dedupe_check`) whose result is the same plan. The apply that follows folds from the remembered verdicts and asks no agent again. |
| GET | `/api/health-docs/dexa-compare` | DEXA-to-DEXA comparison: compares the latest DEXA scan (or ?document=<id>) against the previous DEXA by date across total/regional fat, lean mass, visceral fat, and BMD/T-score deltas. |
| GET | `/api/health-docs/draws` | One row per draw (kind + date), newest first: the Season's and the labs lane's list. A draw's upload and the panels split out of it are one draw, never three rows (repo/lab-draws.ts). Registered ahead of /:id. ?limit= caps the rows. |
| POST | `/api/health-docs/imaging` | Create the durable study shell first; files can then arrive sequentially over separate bounded requests without pretending each page/image is a new record. |
| POST | `/api/health-docs/imaging/dicom-imports` |  |
| GET | `/api/health-docs/imaging/dicom-imports/:jobId` |  |

## `/health-export`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/health-export` | Structured, FHIR-inspired health summary (markers/observations over time + non-marker clinical facts + supplements + active directives) — a portable read-only slice to hand a physician or another tool. Optimal-zone framing, no scores. |

## `/health-metrics`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/health-metrics` | Recent metrics for a source (default all sources) over the last N days. |
| POST | `/api/health-metrics` | Ingest one row or a batch of source-agnostic daily metrics (Apple Health via Shortcuts). |

## `/health-report`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/health-report` | Clinician-facing health report — a doctor-ready, print-to-PDF HTML document (grouped panels + dated progress + a "findings to discuss" lead + DEXA body comp). The PWA opens it in a new tab (?token=); the page itself has a "Save as PDF" button. `?name=` stamps the patient name (also editable on the page). `?sections=` toggles sections (a section off is absent from every format) and `?questions=` carries the athlete's visit questions. `.txt` is the plain-text twin for pasting into a MyChart message body; `.json` is the same packet as data. Optimal-zone framing, no scores — same boundary discipline as /health-export; the informational line always prints. |

## `/health-report.json`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/health-report.json` | The doctor packet as JSON — the live preview's data: the same sections and questions as the HTML/text formats, with a toggled-off section's key absent, plus the section catalog (id, label, included) and the informational line. |

## `/health-report.txt`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/health-report.txt` |  |

## `/horizon-race`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/horizon-race` | Horizon -> Race in ONE request (routes/today-responses.ts): the goal, compliance, settings, this week's run plan / race build / agenda, the upcoming-session note, and the same three week reads for each later Monday in `?dates=` (comma list, at most four). `responses` is keyed by the path each individual route answers, with that route's exact body — every one of those routes still stands on its own. Memoized on the response freshness key like the Today aggregate. |

## `/injury-impacts`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/injury-impacts` | Structured injury timeline: for each active injury, the planned exercises it touches + calm swap suggestions. Deterministic read: suggestion, never a gate. |

## `/insights`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/insights` | The Brief surfaces ONE at a time when the app is opened. GET returns the live stream (new + seen, most recent first); dismissed insights stay in the DB and exports but are hidden here. |
| PUT | `/api/insights/:id` | Mark an insight seen/dismissed and/or record thumbs feedback. On feedback:'up' we ALSO write the insight text to memory so the relationship learns what kind of connection lands. 404 on unknown id (a real lookup, unlike the soft reads). |
| POST | `/api/insights/generate` | Run ONE agentic pass over the whole picture for a single genuine cross-domain connection, dedupe against what we've already said, and store it. Like the health review, ok:false at status 200 is the designed failure signal: the agent found nothing real (found:false) or returned an unusable shape. NO push notification ever fires; the result simply waits in-app. |

## `/journey`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/journey` |  |
| GET | `/api/journey/goal-consistency` | One goal, said once: any disagreement between the profile goal weight/date and the active phase's target/end date, in plain words. A pure read — neither side is overwritten; the athlete says which one stands. |
| GET | `/api/journey/milestones` |  |
| GET | `/api/journey/phases` |  |
| POST | `/api/journey/phases` |  |
| GET | `/api/journey/phases/:id` |  |
| POST | `/api/journey/phases/:id/activate` |  |
| POST | `/api/journey/phases/:id/discard` |  |
| GET | `/api/journey/timeline` | The road ahead: one ordered forward-looking timeline (goal, phase window, scheduled re-checks/re-tests, DEXA re-scan window, block boundary, nearest strength standards). A calm plan, never a countdown — empty DB yields []. |
| GET | `/api/journey/transition-suggestion` |  |

## `/last-set`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/last-set` |  |

## `/last-sets`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/last-sets` | Batch form of /last-set for the PWA's session card, which prefills several exercises at once: ?exercises=Back%20Squat,Bench%20Press returns { "<name>": <last set\|null> } with exactly the value /last-set gives per name. PWA convenience only — deliberately NOT mirrored as an MCP tool, since an agent asks per exercise and a batch adds no capability (see docs/MCP-TOOLS.md). |

## `/learned-timeline`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/learned-timeline` | The legible "what Cairn has learned about you" timeline (pull-only; no scores). |

## `/learnings`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/learnings` | The durable, plain-language learnings drawn from suggestion -> actual reconciliation (e.g. "tolerates higher training frequency than the read assumed"). A quiet read, never a score or a gate — these only season the coach's defaults. Reads the existing 'learning' memory rows; nothing new stored. |

## `/markers`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/markers/aliases` | Marker-name canonicalization (analyte de-duplication). GET lists the learned variant->canonical aliases; POST runs the agentic reconciler over the distinct marker names and persists genuine same-analyte merges (the deterministic normalizer + KB are always on; this learns the long tail). Synchronous like the meal swap: one agent call; ok:false at 200 is the designed failure signal. |
| GET | `/api/markers/priority` | Markers re-ranked by impact (distance from OPTIMAL, most-actionable first). Informational, not medical advice; the impact_score and the optimal `distance` it is built from are internal ordering signals only — neither crosses this boundary (publicMarkerRow), and neither is ever rendered as a user-facing grade. Each row carries "out of range" per the LAB finished (`lab_range`, `lab_out_of_range`, src/repo/lab-range.ts), so the Records page never re-derives it. HRV / Resting HR are re-judged on the same week the directive engine reads (wearableWeeklyMarkerRead, health-focus.ts) so this catalog can never disagree with a directive over the same night's number — a single night still shows as the latest reading, but never as the status. |
| POST | `/api/markers/reconcile` |  |

## `/meal-plans`

| Method | Path | Notes |
|---|---|---|
| PUT | `/api/meal-plans/:id/days` | Replace a plan's days array (manual meal reorder/edit). Preserves every other parsed_json key (daily_kcal, shopping, notes, ...). |
| POST | `/api/meal-plans/:id/recipe` | Agentic recipe for ONE planned meal, cached on the meal inside parsed_json. Cached recipe → instant { ok, recipe, cached:true } unless force. Like the swap endpoint, ok:false at status 200 is the designed failure signal. |
| POST | `/api/meal-plans/:id/swap` | Agentic swap of ONE meal in a drafted plan, honoring an optional free-text hint ("let's go with fish"). ok:false (status 200) is the designed failure signal when the agent returns garbage — the PWA api() helper reads the body regardless of status. |

## `/mealplans`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/mealplans` | `?fields=summary` trims to {id, week_of, status, created_at, constraint_state, adequate, days:[{day, meals:[{name}]}]} — what a screen actually renders, without the full parsed_json/raw_output every row otherwise carries. Additive: the default response is unchanged. |
| GET | `/api/mealplans/:id` |  |
| POST | `/api/mealplans/:id/:status` |  |

## `/memory`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/memory` | ?all=1 includes superseded rows (history) for the curation UI; default hides them. |
| POST | `/api/memory` |  |
| DELETE | `/api/memory/:id` |  |
| PUT | `/api/memory/:id` |  |
| POST | `/api/memory/:id/supersede` | Supersede (mark, never hard-delete): optionally provide a replacement content (a new row is created) or replacement_id (point at an existing row). |
| POST | `/api/memory/consolidate` | Quiet memory consolidation: merge near-duplicates, supersede contradictions, promote recurring observations. Marks, never hard-deletes. On demand here; also scheduled nightly. Designed ok:false at 200 when the agent returns nothing usable. |

## `/mobility-checks`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/mobility-checks` | Mobility self-checks (src/repo/mobility-checks.ts): a few short field tests the athlete repeats, compared only with their own earlier readings. GET lists the readings (newest first) with the catalog of how-to lines; `?check=` narrows to one check, `?days=` bounds it. |
| POST | `/api/mobility-checks` | Log one reading (one side). A refused reading answers 400 with { ok:false, error }. |
| DELETE | `/api/mobility-checks/:id` |  |

## `/mobility-standing`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/mobility-standing` | Where mobility stands: latest per check and side, its direction over at least three weeks, practice days in the last four, and the quiet invite when there is nothing (or nothing recent) to read. |

## `/muscle-load`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/muscle-load` | Acute per-muscle freshness over the last ~2 days — recent strength sets AND endurance sessions folded onto the regions they fatigue (a long ride loads the legs). Lets the Train overview say "recovering from yesterday's ride" instead of "undertrained" on a group that's simply resting. Plain words, no scores. |

## `/muscle-trajectory`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/muscle-trajectory` | Per-canonical-muscle-group advance/stall trajectory + the cadenced strength test-week read. Plain words, no scores; quiet to {available:false}/{due:false}. |

## `/next-step`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/next-step` |  |
| POST | `/api/next-step/done` | done / snooze are the calm "did it" / "not today" feedback: a skipped step doesn't return tomorrow (constitution: pull, never push; the user drives). |
| POST | `/api/next-step/snooze` |  |

## `/nutrition`

| Method | Path | Notes |
|---|---|---|
| POST | `/api/nutrition/checkin` | Quiet adaptive-nutrition check-in: medium/high outcome confidence may support a bounded change; low confidence is hold-only except for a server-verified protective fuel raise from fresh hybrid/fatigue evidence. The agent proposes and the server autonomy policy either schedules it for the next food-day boundary or holds it under explicit review posture. Most weeks nothing has moved (change:false) and no proposal is created. ok:false (status 200) is the designed failure signal, mirroring the swap/recipe endpoints. |
| GET | `/api/nutrition/day` | A calm review of ONE day's logged food: entries stay nullable while legacy totals/remaining stay numeric (missing values contribute zero); additive `known` flags tell newer clients which nutrient sums are complete. A real target adds the gentle "remaining". ?date=YYYY-MM-DD overrides today. |
| GET | `/api/nutrition/expenditure` | Best-effort chosen expenditure with explicit outcome/prior anchors. Read-only; powers the calm "Energy Balance" view. ?window= is safely clamped by the domain. Memoized on the response freshness key (routes/response-memo.ts): a repeat open with nothing logged since answers without re-running the estimator. |
| POST | `/api/nutrition/fueling-feedback` | Save today's (or ?date=) one-tap fueling read. Adherence-neutral; energy/hunger are the 1-3 running-low/steady/plenty scale, coerced/clamped at the trust boundary. Returns the saved row. Body: { date?, energy, hunger?, note? }. |
| GET | `/api/nutrition/fueling-followup` | Fueling follow-through. After a nutrition-target change applies, Today quietly offers a one-tap "how's fueling feeling?" read on days the athlete logs food, only inside the change's 7-day window. Read-only due-check + recent reads; `due:false` is the calm common answer, returned at status 200 like the other nutrition reads (never a 404). |
| GET | `/api/nutrition/goal-pace` | Goal-pace series behind the motivational weight-progress chart: the canonical weigh-in points, the recent-trend line (with a short forward projection), and the straight line to the goal. Read-only, null-safe; ?days= clamps to 14–365. `read` is the ONE weight-trend read (weight-trend.ts): the rate, the ask, the on-pace verdict and the sentence every weight surface prints — a chart draws the series, it never re-judges the pace. |
| GET | `/api/nutrition/intake-band` | The protein anchor and the observed intake band (src/repo/intake-band.ts): where the athlete's weight turned, read ONLY off complete logged days plus the bodyweight response over the same weeks. An observation — never a target, never a maintenance measurement; it bounds energy only and never trims protein. Too few complete days → `status:"too_few_days"`, `band:null`, and the words say so. ?date= overrides today. |
| GET | `/api/nutrition/meal-context` | Composer context for meal logging and amendments: the most recent meal within 3 hours (across midnight), frequent staple ingredients, and food-estimate facts. |
| GET | `/api/nutrition/progress` | Meaning-first multi-week recorded-intake read. The domain clamps ?days= to 14–90, returns every local calendar day with honest unknowns, names record observation density (not full-day completeness), and conditions every target comparison/advice on the records reflecting most of the day. |
| POST | `/api/nutrition/target` | THE ATHLETE'S OWN NUMBER: a direct set of the calorie target, effective today, stamped `source: "user"` — the provenance every downstream read (the next check-in's `previous`, the fuel card, the goal math) keys off. Every other way a target moves is Cairn's, so without this the only lever the athlete holds over a drifting number is arguing with the coach about it. The lean-safe kcal/protein floors still run inside setNutritionTarget; a number outside 1200-6000 kcal is a 400 with the reason rather than a silent clamp, because a typed number quietly changed underneath a person is worse than one they were told was refused. Stating a number also SUPERSEDES any automated change still waiting for a food-day boundary (`userSetNutritionTarget`) — the athlete outranks the machine, so nothing lands on top of their choice tomorrow. Body: { target_kcal, protein_g?, carbs_g?, fat_g?, note?, protein_stated? }. `protein_stated: true` marks a protein number the person typed themselves; without it a low one is not kept as their choice. Returns the saved row. |

## `/onboard`

| Method | Path | Notes |
|---|---|---|
| POST | `/api/onboard` | One free-text intro -> understood + applied, then onboarded. Never bug-to-death: an empty text just marks onboarded. Always returns ok:true; degrades to the deterministic base (about_me + KB supplements) when no agent is reachable. |

## `/performance`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/performance` | The TRAINING-INTELLIGENCE / performance read — the athletic counterpart to /api/health/standing. Benchmarks where the user actually STANDS (each lift's capacity vs sex/age strength standards + VO2max norms), the strength imbalances, the single biggest lever, lifts worth re-testing, a variety nudge, and a holistic balance line. Derived live each call; percentile/level reference reads, no scores. |

## `/plan`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/plan` | Each day carries the same grounded purpose line the /today aggregate and the week-ahead cards read (repo/day-read.ts getPlanWithPurpose) — one source, so the sentence is stable across whichever endpoint fills the client's cache. |
| PUT | `/api/plan` |  |
| GET | `/api/plan.ics` | Subscribe-able iCal of the training template — pull-not-push. Each plan day is a weekly-recurring all-day event (Day 1 → Monday by default; ?start=0..6 to shift, JS weekday where 0=Sun). Subscribe in Apple/Google Calendar via   webcal://<host>/api/plan.ics   (with CAIRN_AUTH_TOKEN set, the PWA's Subscribe link carries the calendar feed token, ?feed=… from POST /api/auth/calendar-link, since a calendar client has no cookie and can't send a header; ?token= still works). Registered before /plan/:day; the literal ".ics" path never matches the :day param. |
| DELETE | `/api/plan/:day` |  |
| GET | `/api/plan/:day` |  |
| PUT | `/api/plan/:day` |  |
| POST | `/api/plan/:day/order-for-effect` | Quiet "Order for effect" — rewrite one day's items into compounds → accessories → finishers → cardio. Returns the day (unchanged when already ordered). 200 + null when the day number is absent — same absence shape as other single-row lookups. |
| PUT | `/api/plan/:day/target` |  |
| GET | `/api/plan/coverage-preview` | What the daily coverage pass WOULD change next, read-only: nothing is drafted or written. |
| GET | `/api/plan/day-detail` | One calendar day opened (Horizon's tap-a-day view, Today's "what's ahead" strip): the day's focus, the lift's exercises with the progression's loads, the run's distance, zone, pace band and quality structure, why the day sits where it does, where to pay attention, and what was done. Read-only. 400 on a malformed date; 200 + null past the end of next week (nothing is forecast there). Registered ahead of /plan/:day. |
| GET | `/api/plan/look-ahead` | The Program landing's look-ahead: today through the end of next week, a row a day (the lift day's name and key movements, the calendar's runs and rest), with the week's context (race-build rung, recovery or deload week). Read-only; registered ahead of /plan/:day, which would otherwise take "look-ahead" for a day number. |
| GET | `/api/plan/quality` |  |
| GET | `/api/plan/recovery-status` | The recovery-week story for the Plan surface: a waiting draft ('drafted'), the applied lighter week in flight ('applied', ~a week from the apply stamp), or null. The Plan tab's banner reads this so a reshaped week announces itself — heads-up + what changed — instead of arriving silently. |
| GET | `/api/plan/recovery-week-preview` | What the daily earned-recovery-week pass WOULD set up next, read-only: nothing is drafted. |
| GET | `/api/plan/redraw` | What is standing right now, so a reload repaints the in-flight state instead of losing it, and a build the coach could not do is visible rather than silent. |
| POST | `/api/plan/redraw` | REDRAW MY WEEK — the Plan tab's own door to the structure hand-off. Chat's `flag_training_structure` used to be the only one, which meant the athlete had to know the magic words; this is the same function, so the same ask typed here or said there resolves to ONE standing flag and ONE built week. What comes back is the server's own readback of what is genuinely in flight, never a claim made at the door.  ok:false at HTTP 200 is the designed failure signal (the PWA's api() helper resolves to the body regardless of status), not an HTTP error. |
| GET | `/api/plan/upcoming` | A calm forward look for the Plan surface: the training/recovery changes the brain will land soon (a recovery week landing Monday, a bounded target change), so a reshaped week announces itself instead of arriving silently. Deduped against the recovery banner's draft; null when nothing is waiting. |
| GET | `/api/plan/week` | Connected week for the Plan tab (did / today / upcoming). Separate from GET /plan so the editor still receives the raw template ring for save. |

## `/planned-activities`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/planned-activities` |  |
| POST | `/api/planned-activities` |  |
| DELETE | `/api/planned-activities/:id` |  |
| GET | `/api/planned-activities/:id` |  |
| PATCH | `/api/planned-activities/:id` |  |
| POST | `/api/planned-activities/:id/cancel` |  |

## `/profile`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/profile` | Read the athlete profile, including optional manual home_location. An active dated trip may override effective coaching location without rewriting home. |
| PUT | `/api/profile` | Partially update the athlete profile. Omitted fields stay unchanged; explicit null/empty clears nullable fields such as home_location. |
| GET | `/api/profile/endurance-schedule` | The athlete's stated run days. days[] is {dow: 0-6 (0=Sunday), kind: easy\|quality\|long\|any}. The run engine and rolling agenda honor these weekdays. `quality` is the stated quality session {type: threshold\|tempo\|vo2\|hills, work_km?, warm_up_km?, cool_down_km?, note?} the engine runs on the quality day. Set through PUT /profile `endurance_schedule` (a body of only `{quality}` changes just the session; `quality: null` clears it; omitted, the stored one stays). A ONE-WEEK move is `{scope: "this_week", days, note?}` — days are this week's remaining run days — and writes only that week's move, leaving the standing week as it is (`{this_week: null}` clears this week's). `week: "next"` makes it next week's move; `skip: [dow]` names standing run days they said to skip; `quality` beside a move is THAT week's session only. This read returns the STANDING days[] (what a write's days replace), with this week's / next week's move beside them as `this_week` / `next_week` {week_start, days, note?}. null when unset. MCP: get_endurance_schedule. |
| POST | `/api/profile/grow-about-me` | Grow profile.about_me from typed memory + family + check-ins (augments, never overwrites blindly). changed:false is the calm, common answer. |
| GET | `/api/profile/movement-considerations` | The athlete's stated movement considerations: lasting, painless conditions in their own words ({items:[{label, detail?, wants_addressed, source, stated_on}]}). They shape plan selection and balance and never gate a lift. Set through PUT /profile (movement_considerations; null or items: [] clears). null when none are stated. MCP: get_movement_considerations. |
| GET | `/api/profile/strength-schedule` | The athlete's stated LIFTING weekdays. days[] is {dow: 0-6 (0=Sunday)} — no kind, because which split lands on which day is the plan's business. The weekday ring lays the plan's strength days onto exactly these weekdays. `split` is the split they named, in their words ("upper/lower"); composed weeks are held to it. Set through PUT /profile `strength_schedule` ({days, split?}: a split string sets it, `split: null` clears it, omitted keeps it; `days: []` clears the days and the split). null when unset. MCP: get_strength_schedule. |

## `/program`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/program/adjustments` | The handful of concrete adaptations due right now — lifts to push/hold/deload, groups that are due, missing-pattern gaps. Plain words, most-actionable first. |
| GET | `/api/program/balance` | Volume balance per canonical muscle group over the last N weeks (default 2). Plain words: which groups are due, which are over, and an adherence-skew summary. No scores — band labels (low/productive/high) are the output. Lifts no group could count are named in `ungrouped` rather than silently dropped. |
| GET | `/api/program/blocks` | Periodization blocks (the mesocycle model the coach periodizes toward). |
| POST | `/api/program/blocks` |  |
| PUT | `/api/program/blocks/:id` |  |
| POST | `/api/program/blocks/:id/advance` |  |
| POST | `/api/program/blocks/:id/complete` |  |
| GET | `/api/program/blocks/active` |  |
| POST | `/api/program/blocks/ensure` | Ensure ONE active periodization block exists (auto-create a sensible default aligned to the user's goal when none is running; idempotent — never resets an in-progress block). Keeps periodization live without waiting for the scheduler's weekly slot. |
| POST | `/api/program/compose-week` | Compose the FIRST training week for an athlete who has no plan at all — the one producer that can write a week from nothing (progression, the run engine and the weekly evolution all require a plan and no-op without one). Emits a DRAFT `days` restructure covering strength AND endurance, which the autonomy layer treats as structural: it announces first and lands at a natural boundary with one-tap Undo. Same durable-background-job shape as /program/evolve. With a week already on the plan composeWeek returns the designed { ok:false, error } at 200 pointing at evolve. |
| GET | `/api/program/equipment` | The persisted equipment/preference profile (free text) that RANKS variation suggestions by what the user can actually load. GET reads it (+ the parsed equipment types); PUT replaces it (null/'' clears). A plain profile field. |
| PUT | `/api/program/equipment` |  |
| POST | `/api/program/evolve` | Adaptive program evolution: read the program-state, draft a plan EVOLUTION (progress / deload / rotate-a-variation / periodize), then route it through the autonomy layer. Under lead_mode='lead' a bounded, reversible evolution quiet-applies at its natural boundary and a structural restructure announces first (one-tap Undo, surprise budget honored); under 'review_everything' it parks as a DRAFT proposal for review — same propose→apply path as /agent/run. The `autonomy` field says which. |
| GET | `/api/program/playbook` | The deterministic TRAINING PLAYBOOK — plateau-type plays (strength/endurance/ mono-stimulus/hybrid-interference) + an adherence-fit restructure read, each with plain-language adaptations the evolve-program loop can focus on. Suggestion only: never mutates the plan, never a score. Quiet ("no signal strong enough") at steady state. ?date= / ?window= optional. |
| GET | `/api/program/progression` | Per-lift next-session prescription for every strength item on a plan day. ?day=N selects the day; omit to default to the plan day today's read points at (the "upcoming session" the Brief already suggests). Returns [] when the day has no strength items or does not exist. |
| POST | `/api/program/progression/apply` | Build a DRAFT plan proposal from the current day's per-lift prescriptions, then route it through the autonomy layer (buildProgressionWithAutonomy, shared with MCP so the two never drift). Under lead_mode='lead' a bounded target nudge quiet-applies at its natural boundary with a decision + one-tap Undo; under 'review_everything' the draft stays a plain reviewable draft (autonomy tier 'ask'). A "hold" (incl. an autoregulation-braked hold) is still dropped; a "vary" becomes a real {swap:{from,to}} change. Returns { ok:true, proposal, autonomy } or { ok:false, error } at 200 (the designed-failure signal — nothing wrong at the HTTP level, just nothing to do). |
| POST | `/api/program/run-plan/apply` | RETIRED: runs are not written onto the plan (migration 110) — the week's runs are computed live by weeklyRunPlan on the stated run days. Answers the designed {ok:false, error} so an older client gets a clear reason rather than a 404. |
| POST | `/api/program/swap` | Draft a single-exercise SWAP (rotate `from` out for `to` on a day) as a DRAFT proposal via the propose→apply path — behind Today's "rotate one in" chips. Never auto-applied. Returns the designed { ok:false, error } at 200 on bad input. |
| POST | `/api/program/swap/apply` | Swap AND apply in one tap — the in-session "rotate one in" chip. Unlike /program/swap (draft → review in Coach), this lands the swap in the plan immediately so the athlete can log against the new movement now; the plan adapts as they go. Returns { ok:true, swapped } or the designed { ok:false, error } at 200. |
| GET | `/api/program/variations` | Exercise variations / alternatives (the plateau-break + "make it interesting" library). ?exercise= required; ?mode=alternatives with bodyweight=1 / avoid= for swaps. |

## `/program-state`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/program-state` | Adaptive program state: per-lift trend + plateau/stall, volume landmarks, mesocycle position, endurance trends — the deterministic read the evolve-program proposal builds on. Informational (no score, no gate). |

## `/progress`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/progress/:exercise` |  |

## `/proposals`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/proposals` |  |
| POST | `/api/proposals/:id/apply` |  |
| POST | `/api/proposals/:id/discard` |  |
| POST | `/api/proposals/:id/lead` |  |

## `/race-build`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/race-build` | The RACE-BUILD layer over the run plan: an estimated finish/pace for the dated race and how it is moving, per-session pace bands off the target, the week-by-week ladder to race week, and the seven-day leg map (runs + heavy-lower days + the habitual ride) with where heavy squats belong in this phase; this week actual-first (every run logged, extras included, a server recap, and whether the week is already closed). Suggestion only; {available:false, reason} without a dated race with a distance. |
| GET | `/api/race-build/days` | The race COUNTDOWN: today through race day, one row a day (the run with its distance, pace band and quality parts, the lift with a legs-lighter mark, travel, the coach's changes on the day), grouped by the build's weeks. Only within three weeks of a dated race — {available:false, reason} otherwise. `?through=race` (the default) or a YYYY-MM-DD that stops earlier. Read-only; src/domain/training/race-days.ts. |

## `/reaction-model`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/reaction-model` | All read-only, plain words, no scores: the personal coaching team, surfaced for the PWA. |

## `/ready`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/ready` | Readiness is stronger than liveness: prove SQLite is readable and expose only compact durable queue counts/ages/failures plus scheduler freshness and build provenance. Optional coaching providers never gate readiness. |

## `/recent-training`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/recent-training` | The unified "Lately" feed: finished strength sessions + cardio activities merged, newest-first, with the real Garmin start time + body-reaction detail folded in. |

## `/records`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/records/search` | Records search: one search across markers, health documents, visit notes and body readings. ?q= (every word must match) and ?group=out_of_range\|panel\|newest (default out_of_range). "Out of range" keys on the LAB's range (its flag, or the range it printed — src/repo/lab-range.ts, the rule the Records page reads too); outside-optimal is its own mark, never merged into it; panel order is MARKER_GROUPS order; each marker carries its reading's age for its own kind of marker. Read-only. Informational, not medical advice. |

## `/recovery`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/recovery` | Unified recovery view (Garmin + Apple/other merged) — graceful when empty. |
| GET | `/api/recovery/baseline` | Personal-baseline recovery bands: today's HRV / resting HR / sleep vs the athlete's own range — their newest 28 readings from within the last 180 days, so an episodic wearer has one too — each a plain-language phrase (no score). A dimension without enough readings is simply absent; `{ dimensions: [] }` when there's nothing to say. When the newest reading is too old to speak for today, `position`/`current` are null: the band still renders, dotless, with its provenance (`readings`, `span_days`, `last_reading_date`) so the client can date it honestly. Drives the quiet band rows under the Today wearable card. |

## `/research`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/research` | Read cached evidence (by ?topic= and/or ?marker=). Always available: reads the cache only, never the network, so it works even with research disabled. |
| POST | `/api/research` | Run a cited, web-grounded evidence pass for ONE question and cache it. Gated by settings.research_enabled: when off, serves only cached evidence and returns ok:false (the designed signal, at 200): never reaches the network. Informational, not medical advice. |

## `/run-compliance`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/run-compliance` | Run compliance (closing the runner loop): prescribed plan cardio vs this week's logged efforts, in plain words ("32 of 40 km this week"). Never a 0-100 score. Reads through runComplianceRead so an applied plan with nothing to say for this week falls back to the live weekly mix (`basis` reports which) instead of quoting a fossilized target. |

## `/run-plan`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/run-plan` | The RUNNING brain: this week's deterministic periodized run mix (N easy Z2 + 1 long + 1 rotated quality, each with a bpm-bearing zone + interval structure) and the user's real HR-zone bpm bands. The endurance counterpart to /performance. Both degrade to {available:false} for a non-runner / no zones. |

## `/run-zones`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/run-zones` |  |

## `/session-additions`

| Method | Path | Notes |
|---|---|---|
| POST | `/api/session-additions` | Mid-session exercise ideation ("Ideas to add"): fast, grounded in what is already logged today, remaining card items, skips, injuries, and tomorrow's run/lift. Preview-only; the athlete picks individual items to append via POST /daily-session/items. |

## `/session-compose`

| Method | Path | Notes |
|---|---|---|
| POST | `/api/session-compose` | Stage 3 — bounded agent composition. Compose ONE session strictly inside the deterministic Stage 2 envelope: the agent proposes, the server verifies every item against the envelope's exclusions/caps and safe novel-exercise rules, and an absent/malformed/over-excluded output degrades to a deterministic session. Preview-only (never applied); accept it later via /daily-session/prepare with source agent_suggest + this job's id. Always returns a usable session. |

## `/session-primer`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/session-primer` | The pre-session primer — a calm, DETERMINISTIC "a coach was already here" read the /app/session surface shows on open: why today's session is what it is (reused from the Brief), what changed since last time, what to watch, and what's fresh. Synchronous + agent-free (never blocks on a CLI). Returns the primer, or `null` (200) when there's nothing worth saying beyond the Brief — the PWA api() helper reads the body regardless of status, so null reads as a clean "no primer". |

## `/session-suggest`

| Method | Path | Notes |
|---|---|---|
| POST | `/api/session-suggest` | Build ONE session for today on demand ("ask it for a session right now"). A SUGGESTION the user can act on or ignore — NOT saved/applied as the plan. Like the meal-swap endpoint, ok:false at status 200 is the designed failure signal (the PWA api() helper reads the body regardless of status). Optional train_anyway records that the ask itself was the intent to train, which is what lets the suggestion keep its movements when it is accepted on a rest day (acceptance revalidates against the live envelope and would otherwise clamp every item away); the PWA sends it, agents must opt in explicitly. |

## `/sessions`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/sessions` |  |
| POST | `/api/sessions/:date/feedback` | Optional per-session feedback — the human side of autoregulation. A missing session for the date is a normal "not yet" state, so this returns null rather than throwing. Values are clamped in the repo. |
| GET | `/api/sessions/:id` |  |
| POST | `/api/sessions/:id/finish` |  |
| GET | `/api/sessions/:id/highlights` | Motivational progress for one session: PRs set, per-exercise comparison to last session, and a small trailing-7-day rollup. Soft read — an unknown session is a normal "no highlights" state, so return 200 + null (the /sessions?date= convention), not 404. Factual, never a score. |
| PUT | `/api/sessions/:id/notes` | Edit a finished/past session's notes (history correction). |
| POST | `/api/sessions/:id/reopen` | Reopen a finished session to keep logging (clears finished_at). |
| GET | `/api/sessions/debrief` | Calm 2-3 line debrief synthesizing a completed run and/or finished strength session on ?date=YYYY-MM-DD. Soft read: returns 200 + null when nothing is logged. |
| DELETE | `/api/sessions/skip` |  |
| POST | `/api/sessions/skip` | Mark a planned exercise as intentionally skipped for today (or a passed date). Designed 200 + ok:false when there is no matching open session / plan item. |

## `/sets`

| Method | Path | Notes |
|---|---|---|
| POST | `/api/sets` |  |
| DELETE | `/api/sets/:id` |  |
| PUT | `/api/sets/:id` |  |

## `/settings`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/settings` |  |
| PUT | `/api/settings` |  |
| POST | `/api/settings/picture-key` | "Save and check" for the picture (Gemini) key. A key Google rejects never replaces the stored one; one that could not be checked is stored and says so. The answer carries the settings read only, never the key. |
| POST | `/api/settings/units/detect` | The PWA's one-time first-run hint: its locale and zone. A fresh install that never chose units adopts the units they point at (unit-system.ts); anything else is a no-op that answers with the units in effect. Never overrides a choice the person made. |

## `/since-last`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/since-last` | The "since you last looked" continuity line standalone (or null). |

## `/stats`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/stats` |  |

## `/strength-capability`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/strength-capability` | Strength progress per movement unit and per muscle group, the single lift as evidence. Directional words only, never a score; each in-plan unit the plateau ladder covers carries its `next` lever (capability-ladder.ts); {available:false} when the read could not be made. |

## `/strength-journey`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/strength-journey` | One explicit athlete-selected anchor lift. GET is strictly read-only; PUT snaps the target now and supersedes the prior active objective atomically. When no objective exists, the GET folds in a reachable anchor suggestion (computed from the standards capacities only in that case, so an existing journey pays nothing). |
| PUT | `/api/strength-journey` |  |
| POST | `/api/strength-journey/suggestion/dismiss` | Quiet the anchor-lift invitation for a long while (a suggestion, never a nag). |

## `/strength-journeys`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/strength-journeys` | Every anchor the athlete is rebuilding, one journey each (an athlete may hold several at once — one active objective per lift). Read-only; the single /strength-journey above still answers with the primary anchor. |

## `/strength-objectives`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/strength-objectives` | The raw objective rows (active + history). Read-only. |
| POST | `/api/strength-objectives` | Create one anchor objective. Mirrors PUT /strength-journey exactly — the plural path is what an athlete (or the coach agent) calls once per lift to hold several anchors in parallel; each call supersedes only the prior objective ON THAT LIFT. |
| POST | `/api/strength-objectives/drop` | Drop a lift goal by lift name or row id, and bring it back as it was. Both answer { changed, objective }: idempotent (`changed: false` when it already stood that way), null when there is no such goal, 400 when the name fits two. |
| POST | `/api/strength-objectives/restore` |  |

## `/suggestions`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/suggestions` |  |
| POST | `/api/suggestions/reconcile` | Reconcile past suggestions to what actually happened, writing durable learnings. Deterministic, no agent. Also scheduled quietly. |

## `/supplements`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/supplements` | Me -> Health "What you're taking". ?all=1 includes stopped ones (active=0). |
| POST | `/api/supplements` | Add one already-structured supplement (dedup by canonical name). |
| DELETE | `/api/supplements/:id` |  |
| PUT | `/api/supplements/:id` |  |
| POST | `/api/supplements/understand` | The headline: free text -> understood + approximated + stored. Returns the items. |

## `/support-work`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/support-work` | Support-work read: for each lagging COMPOUND lift (plateaued/regressing) whose CONTRIBUTING muscles run under their productive volume, one targeted supporting- work suggestion (build the weak synergist — e.g. direct triceps for a stalled bench — instead of only rotating the movement; if the lift's own prime mover is under-trained it says the lift may simply be under-practiced). Plain words, suggestion-not-a-gate, no scores; [] when nothing lags. ?date= optional. |

## `/symptom-links`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/symptom-links` | Symptom <-> marker connections: a symptom the user logged (in a life event or a check-in note) co-occurring with a genuinely out-of-optimal marker: a quiet "worth mentioning to your clinician" read. Informational, never diagnostic; [] when nothing co-occurs. The connected brain reaching ACROSS the logs. |

## `/team-week`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/team-week` |  |

## `/telemetry`

| Method | Path | Notes |
|---|---|---|
| POST | `/api/telemetry/client` | Best-effort browser error/API-failure ingestion. Accepts only the bounded, privacy-scrubbed client diagnostic contract. The server derives fingerprint, route family, tab and build identity; it never trusts those client values. |

## `/test-week`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/test-week` |  |

## `/today`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/today` | One server read for the whole Today open: the independent low-risk reads the client used to fetch separately (/plan, /sessions?date=, /stats, /profile, /exercises) PLUS the per-plan-day last sets, that day's progression, the strength journey, the salience agenda and the conductor's focus. Every one of those routes still exists and answers identically — this only collapses the request count; the client still primes their individual SWR keys.  `?surface=today` (the Today tab) widens it with `responses`: the bodies every other Today GET would answer, keyed by the path the client asks with (routes/today-responses.ts), so the whole open is one trip. `?surface=session` (the Session destination) carries the Session's own reads the same way.  Memoized on the response freshness key (routes/response-memo.ts): a repeat open with nothing logged since answers the stored body — or a 304 — without recomputing. A week-ahead refresh the fan-in kicked is remembered beside the body and re-kicked on every hit (ensureWeekAheadJob dedupes), as GET /week-ahead does on every serve. |
| GET | `/api/today/stones` | The six stones (v2 wave 4): Strength, Endurance, Fuel, Recovery, Body, Heart — one plain word and a reading-layer tone each, projected on the server from the signal state and the domain reads (src/domain/today/today-stones.ts). A part of the picture with nothing fresh reads "quiet", never low; no score. A pure read. |

## `/today-agenda`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/today-agenda` | The Today salience arbiter: ONE ranking + budget pass over the whole Today surface, so only the 1-2 things that matter most today render inline and the rest collapse behind a quiet "more". Marking "seen" at the end (debounced) powers the "since you last looked" continuity line. |
| POST | `/api/today-agenda/ack` | Presentation acknowledgement only: health-focus retires its current semantic revision without resolving/dismissing the underlying directives; the fast-loss-attention item retires the current cut-quality episode for 14 days. Materially new evidence can create a new revision and surface either item sooner. |
| POST | `/api/today-agenda/dismiss` | A dismiss is DIFFERENT from an ack: ack is a presentation-only revision retire (health-focus / fast-loss-attention only, and it can 409 stale). Dismiss is the generic "hide this card" affordance every dismissible agenda candidate already has client-side — this just also records the evidence row (surface_dismissals) so a REPEATED dismissal of the same card can, over time, feed the same soft suppression a thumbs-down already drives for insights. Fire-and-forget from the client; always 200 (recording is best-effort, never blocks the dismiss itself). |

## `/today-asks`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/today-asks` | The Brief's quiet questions (src/domain/today/brief-asks.ts): the trip-eve "Lifting on the trip?" and an unanswered race-adaptation return, back ONCE. Pull, never push — the Brief reads this when it opens; nothing notifies. Not memoized: the evening edge and an answer both move it. The answer writes through existing paths and returns `{ok:false, error}` at HTTP 200 when it cannot land (the designed failure signal). |
| POST | `/api/today-asks/answer` |  |

## `/today-digest`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/today-digest` | What the team changed lately, one lift per row with before -> after and the decision's server-owned Undo (src/domain/today/today-digest.ts). A projection over the Changes feed; pure read. Set-aside drafts live in the feed, not here. |

## `/today-path`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/today-path` | The path under the Brief: the race estimate, the weight and the anchor lift with their trends, the dated milestones ahead, the ONE lever for this week, and the progress board (src/repo/today-path.ts). Real measures in real units, no score. A pure read; ?date=YYYY-MM-DD defaults to today. |

## `/today-plan-day`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/today-plan-day` | Canonical implicit plan-day choice for Today/Session. Manual day selection is an explicit client override and therefore does not call this route. The public DTO is deliberately bounded: internal candidate scores and load arrays stay on the server. |

## `/today-read`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/today-read` | The day intelligence read — the soul of the product. Judges what KIND of day today should be (train / easy / rest) as a calm SUGGESTION, never a gate. ALWAYS 200: the agentic read writes the human sentence, and if no agent is reachable (or it returns garbage) it falls back to the deterministic floor so the Brief always has something true to say. ?override= lets the launchpad chips reshape the read ("rough night" / "short on time" / "train anyway").  Fast path: the canonical (no-override) read is cached per day — written nightly by the scheduler and on any miss — so the morning open is instant and never waits on an agent subprocess. Overrides always recompute (they're transient).  The canonical read (no override, no reset) is also memoized on the response freshness key (routes/response-memo.ts): a repeat open whose inputs have not moved — no log, no sync, no agent run landing — answers the same body, or a 304, without re-running the reconciliation. A steer or a reset always computes. |
| POST | `/api/today-read/reshape` | Background the Brief OVERRIDE reshape ("rough night" / "short on time" / "train anyway") as a durable job, so a steer survives a tab switch / reload / restart like the other 7 ops. The canonical GET /api/today-read (and ?reset=1) stays synchronous (cached + deterministic floor); this POST is ONLY for the agentic override reshape. The job's `done` result is byte-for-byte what GET /api/today-read?override= returns, so the PWA reuses its Brief render. This always queues: a user-facing request never waits on a coaching CLI. |
| POST | `/api/today-read/trade-rest` | The rest trade — "train today, rest tomorrow", written onto the calendar. Deterministic, synchronous, agent-free: it claims TOMORROW with one context event and hands back today's re-derived read plus train_anyway, so the Brief can reveal the plan on the same tap. Only offered on a quiet day that is about rhythm (the ceiling-easy read, any easy read, the week's own rest day); a rest grounded in the athlete — a rest-grade reading, a symptom, anything clinical — refuses as `{ok:false, error}` at HTTP 200, the designed failure signal the agentic endpoints here already use. Idempotent per date, never more than one open trade, and the plan's ring is untouched — the calendar carries the trade. |

## `/today-side`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/today-side` | One trip for the Today screen's small independent side panels (context events, health synthesis, Garmin daily, recovery bands, meal plans) instead of one GET each. A PWA convenience: every individual route still exists and still owns its semantics, each key here is that route's own read, and a key whose read fails comes back `null` so one panel's failure never takes the others with it. The key set is exactly what the Today side loaders read — directives, insights and the team week are NOT fanned in, because nothing on this path renders them. |

## `/today-strength-line`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/today-strength-line` | Today's lift in one line — plan day NAME, its state off the log, a rest/easy read as a caveat, a run logged today beside it. Every strength surface renders this verbatim; the Brief and the aggregate carry the same object. |

## `/train-home`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/train-home` | Train in ONE request (routes/screen-responses.ts): `?view=week\|overview\|program\|endurance` picks the screen (`week` is the landing, with the next session's day detail; `goal` serves Horizon's goal line, `fuel` Train › Intake with `?hour=`), `?date=` is the device's local day its dated reads are keyed by. `responses` is keyed by the path each individual route answers, with that route's exact body — every one of those routes still stands on its own. Not memoized: the reads are computed on every open, as the individual routes are. |

## `/training-agenda`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/training-agenda` | Rolling weekly run intentions: actual compatible logs close intentions and suggested openings move around real strength/endurance load. Any completed run occupies its actual date; moderate/hard cross-training also reserves its date, while light cross-training may still share a clean easy-run opening. Runs that closed no intention ride out as `extras`. Read-only; unfinished work creates no catch-up debt. |

## `/training-drive`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/training-drive` | The UI-ready read: what is in force, what it opens, what never yields, and on a push day what is still holding today back ("why not more"). ?date= reads another day. MCP: get_training_drive. |
| PUT | `/api/training-drive` | Set the drive: {drive:'push', until?:'YYYY-MM-DD', scope?:'block', words?} starts a dated push stance (recorded in the decision ledger with a one-tap Undo); {drive:'steady'} steps back. Always 200 — a refusal is {ok:false, error}. MCP: set_training_drive. Chat: the set_training_drive action. |
| POST | `/api/training-drive/offer/accept` | The coach's open push offer (`read.offer`): an ASK the log earned, never a change. Accept = the same setTrainingDrive a stated push uses (two weeks, with its Undo); dismiss = "not now", remembered for four weeks. Body: {decision_id?} — the offer the athlete is answering; a stale id is refused. Always 200; a refusal is {ok:false, error}. MCP: accept_push_offer / dismiss_push_offer. |
| POST | `/api/training-drive/offer/dismiss` |  |

## `/training-intent`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/training-intent` | Read the athlete-owned ordered priorities, endurance role, and optional sport-specific duration capability plus its evidence-based current status. |
| PUT | `/api/training-intent` | Set or clear ordered training intent. A dated race remains a separate endurance goal and cannot silently replace this durable hierarchy. strength_role "none" = they said they do not lift; it may be sent alone, null clears it. |

## `/training-load`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/training-load` | This week's training load vs the athlete's own trailing typical (weekly set count over the prior 8 weeks) — a plain-language band, "running hot" only when genuinely above typical. `{ band: null }` until there's enough history. Drives the quiet load-band row in the Train overview header. |

## `/training-symptoms`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/training-symptoms` | The athlete-owned movement-symptom lifecycle. Reads are calm evidence only: trial readiness remains movement-specific and never resolves the symptom. Repeat `movements=` to ask one question for a whole session ("which of these does an active symptom load?"); each returned row carries `relevant_movements`. `seed_legacy=0` keeps a pure render read from triggering the legacy import. |
| POST | `/api/training-symptoms` | Record one athlete-reported area. Same-source/date retries return the existing active record. |
| POST | `/api/training-symptoms/:id/recur` | Explicitly reopen a record, optionally resetting evidence only for one exact movement. |
| POST | `/api/training-symptoms/:id/resolve` | Explicitly close one record; tolerance observations never call this path on their own. |
| POST | `/api/training-symptoms/:id/tolerance` | Record one movement-specific pain-free or pain-present observation. |
| POST | `/api/training-symptoms/observation` | One exercise-card answer becomes one canonical, session-bound movement observation. The use case owns lifecycle relevance and atomicity. |

## `/trajectory`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/trajectory` |  |

## `/update`

| Method | Path | Notes |
|---|---|---|
| POST | `/api/update/apply` | Start this host's update method (src/hosting.ts): POST the platform's deploy hook, or write the trigger file the installer's updater watches. A host that updates itself (Railway) or only by hand answers 409 with the sentence explaining how; a hook the host refused or never answered is a 502. The hook URL never leaves the server. |

## `/update-check`

| Method | Path | Notes |
|---|---|---|
| POST | `/api/update-check` |  |

## `/update-status`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/update-status` | Cached release status; the scheduler refreshes it and POST performs an explicit operator-pulled check. |

## `/version`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/version` | Semantic version plus exact build SHA/build id for deploy correlation. |

## `/volume`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/volume` |  |

## `/week`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/week` | One calendar week as Horizon's Week page reads it (src/contracts/week-read.ts): the frame (one stage word, block week, countdown), the week's summary sentence, totals in the athlete's units, a chip per day with its planned dose as a word and a relative height, what is still open, the next milestones and the goals. Built on the same planWeek cells /plan/week answers (kept as the strip's alias). 400 on a malformed ?start=; absent means this week. |

## `/week-ahead`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/week-ahead` | The week ahead — a calm forward look (lift / run / mixed / rest across the next several days). Agentic with a deterministic plan-rotation floor, so it always returns a usable shape even with no agent. Cached per day+plan+goal.  This GET never spawns a CLI inline: weekAheadServe reads the cache synchronously (fresh cache / stale cache / the deterministic floor) and, on a miss or a stale hit, ensureWeekAheadJob kicks (or joins) a durable background job that runs the real agentic read and refreshes the cache for next time — deduplicated so a burst of opens never spawns more than one CLI per day.  Memoized on the response freshness key: the served body is remembered, and the refresh kick still runs on EVERY serve that needs one (ensureWeekAheadJob dedupes), so a remembered "computing" floor never strands the agentic read. |

## `/week-training-load`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/week-training-load` | The whole-week load read: the rolling seven days to `date` (default today) across every sport plus the lifting, the ISO week's intentions and totals, key-run spacing, the cross-training day and the next 48 hours (src/repo/week-training-load.ts). |

## `/week-wins`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/week-wins` | The week's motivational rollup (new bests, days trained, hard sets, filled volume, weight-trend pace) ending at ?date= (default today). Evidence of forward motion, in plain words — never a 0-100 score. |

## `/welcome`

| Method | Path | Notes |
|---|---|---|
| POST | `/api/welcome` | The coach's first conversation: the person's own words → understood, a first week and a starting food target put in place, the exchange saved to Ask. Agentic, so it always queues a durable `welcome` job ({ok:true, job}); the job's result is the reveal ({ok, reply, week, week_state, fuel, fuel_state, applied, agent, tried}) or the designed {ok:false, error, tried} when no agent answered (src/coachOps/welcome.ts). |
| GET | `/api/welcome/first-week` | The first week, for the app outside the welcome (src/repo/first-week.ts): while it is being built, the days written so far (Today's "coming together" card); once it lands, a one-shot `ready` (or `failed`) the app says once, in-app, then marks seen. Never an OS notification. `final` tells a client there is nothing left to ask about. |
| POST | `/api/welcome/first-week/seen` |  |
| POST | `/api/welcome/follow-up` | The welcome's one follow-up answer (src/coachOps/welcome-follow-up.ts): the run days and weekly distance the person wrote, read from their words and applied through the existing setters — never an agent, so it answers at once, while the week composes. Always {ok:true, reply, applied, week}; what could not be read is said back plainly. |

## `/what-if`

| Method | Path | Notes |
|---|---|---|
| POST | `/api/what-if` | The athlete asks a hypothetical in words ("what if I lifted three days instead of four?"); the team answers with ONE proposed change and its ripple across the six stones. It is agentic, so it always queues a durable job (a user-facing request never waits on a coaching CLI): the body is {ok:true, job}, and the job's result is {ok, date, question, change, ripple[], source, agent, tried} — or the designed {ok:false, error, tried}. The read NEVER changes anything and always reads today. Optional `hint` {area, direction} is a structured nudge; the words still decide. |
| POST | `/api/what-if/do` | "Do it": hand the what-if's change to the team as a DRAFT. The body is {job_id} — the server reads the question and the change from that job's own stored answer (never a client echo, so the clinical mark cannot be dropped), writes a plan proposal and routes it through the ONE autonomy policy. The app's tap IS the athlete's yes (their explicit request), so it never comes back as a second question; anything clinical is still held clinician-directed, a calorie number the nutrition floors had to move still waits on them, review_everything still asks, and a goal is never drafted (it is theirs to name, in chat). Never applies on its own authority. {ok:false, error, tried:[]} at 200 when there is nothing concrete to hand over. |

## `/whole-person-trajectory`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/whole-person-trajectory` |  |

## `/you-health`

| Method | Path | Notes |
|---|---|---|
| GET | `/api/you-health` | You -> Health in ONE request: the standing overview's reads plus the open leaf's own (`?leaf=health\|records\|markers\|share`), or the You landing's own (`?leaf=landing`: the data coverage, the latest result, the DEXA comparison and the directives). Health data throughout, so no-store (api.ts). |

---

*The MCP surface mirrors most of these operations — see [MCP-TOOLS.md](MCP-TOOLS.md).*
