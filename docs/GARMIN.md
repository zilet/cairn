# Garmin Integration

Cairn treats Garmin as one input source. It does not make Garmin the plan authority:
manual lifting logs remain the source of truth for strength progression, while Garmin
activities and recovery metrics inform load, fatigue, conditioning, and goal context.
For parallel strength tracking, Cairn is the workout ledger and Garmin is the sensor
layer feeding heart-rate, recovery, and body-response context into the connected brain.
For a same-day strength session that already has Cairn-logged sets, reconciliation
keeps those exact exercises and sets authoritative and adds only Garmin physiology
(duration, heart rate/zones, calories, and training effect) plus an optional narrative.
Garmin-detected sets are imported only when the session is still empty as its queued
strength job begins. A movement the import mints under the watch's own category title
gets the same background naming pass a hand-logged one does, so a title like "Bar Cable
Machine Triceps Extension Push Down" is tidied (or, when the cleaner name reads like a
different movement, offered on the exercise sheet for a yes/no) rather than kept forever. A detected set the watch could not put a movement on (Garmin's
`UNKNOWN` category) is never logged under a placeholder exercise: it is parked on the
session as an unattributed set and shown on the session card, so the work is visible
and the athlete can log the real lift. An empty session stays pending between reconciliation and that
job, so any Cairn sets logged in the interval become authoritative. Empty or unusable
watch set data does not resolve that pending state: with enrichment unavailable, an
agent failure, or no usable agent fallback, a later Cairn log can still win. A richer
later watch sync becomes watch-authoritative only if the session is still empty when
its usable set batch is committed. Set batches and their per-activity import markers
commit atomically, so a failed batch is safe to retry. The resolved watch-only policy
is preserved across later re-syncs. Legacy linked sessions without an authority marker
resolve conservatively: any existing sets make Cairn authoritative because their
provenance cannot be established safely.

## Personal API (official read path)

A personal Garmin account can sync without a password. In Garmin Connect on the
web, open Settings → Personal API Key and paste that key into Cairn
(Settings → Garmin Connect, or `GARMIN_PERSONAL_API_KEY`). The key is read-only.
Cairn exchanges it for a short-lived bearer and reads activities, the activity
file (laps, heart-rate time in zone, running dynamics, strength sets), and the
daily wellness ranges (sleep, HRV, weight, VO2max, fitness age) from
`https://personal.connectapi.garmin.com`.

```bash
GARMIN_PERSONAL_API_KEY="..."
# optional; this is the default
GARMIN_PERSONAL_API_BASE_URL="https://personal.connectapi.garmin.com"
```

A saved key overrides the env var. Blank leaves the saved key in place;
`clear_garmin_personal_api_key` (MCP `set_settings`, or **Clear saved key** in
Settings) clears it. With `CAIRN_SETTINGS_SECRET_KEY` set, the key is encrypted
at rest the same way as the Garmin password (AES-256-GCM, `enc:v1`). The raw
key is never returned by settings. `getSettings().secrets_encrypted_at_rest`
is true only while that env key is configured; the Settings screen says so.

Email and password stay the path for **strength write-back** (Cairn → Garmin)
and for anyone who has not created a Personal API key. When a key is configured
and no legacy login is, reads use it (`garmin_sources.mode = personal_api`) and
skip the unofficial client.

### Hybrid mode

When a Personal API key **and** a Garmin email/password are both configured,
the source mode is `hybrid` (`getSettings().garmin_mode` reports the same:
`hybrid`, `personal_api`, `unofficial`, or `none`).

The Personal API stays the primary read: activities, the activity `.FIT` file,
and the daily wellness ranges. Immediately before those daily rows are saved, a
best-effort gap-fill logs in with the legacy connector and asks only for the
proprietary endpoints the Personal API 404s:

- training readiness, for the most recent three days in the window
- training status, acute load, and training-load balance
- race predictions (5K, 10K, half, marathon)
- endurance score and hill score
- skin-temperature deviation, only when `GARMIN_SKIN_TEMP_ENABLED` is set

That helper has a 25-second deadline. A login, MFA, Cloudflare, or timeout
failure is logged and dropped. It never fails the Personal API sync and never
blocks strength write-back, which still uses the unofficial connector on its
own. The bearer cache for the Personal API is written atomically
(`.personal-api-bearer-token.<pid>.tmp`, mode `0600`, then renamed) under a
`0700` token directory, so a crash mid-write cannot leave a half token, and
the file stays owner-only inside the container.

## Current Local Connector

The local experimental connector uses the unofficial `garmin-connect` Node package.
It is intended for self-hosted personal use and pilots where every user explicitly
provides their own Garmin credentials. Strength write-back always uses this path.

Environment:

```bash
GARMIN_USERNAME="you@example.com"
GARMIN_PASSWORD="..."
# optional; defaults to data/garmin-token
GARMIN_TOKEN_DIR="/path/to/token-dir"
```

You can also enter the Garmin email/password in the PWA Settings tab. Saved
settings override `GARMIN_USERNAME` / `GARMIN_PASSWORD`; blank secret fields in
Settings preserve the current saved/env value. **Clear saved key** and **Clear
saved password** send `clear_garmin_personal_api_key` / `clear_garmin_password`
on the next settings save, so a credential can be rotated or removed without
editing the database. For the lowest plaintext exposure, prefer env vars. If
you use Settings for the password or the Personal API key, set a stable
`CAIRN_SETTINGS_SECRET_KEY` in the container environment (64 hex characters, or
any string — Cairn hashes it to an AES-256 key). Cairn stores new Settings
secrets encrypted at rest and seals older plaintext rows the next time settings
or Garmin credentials are read. The Garmin password and the Personal API key
use that same seal. Keep the key backed up: if it is lost, encrypted Settings
secrets must be re-entered. Without it, Settings says so and stores the
secrets as they were typed.

Manual sync:

```bash
npm run garmin:sync -- --days=30 --limit=100
```

REST/MCP:

- `POST /api/garmin/sync` with `{ "days": 30, "limit": 100 }` — answers at once with a
  background `garmin_sync` job (`{ok, queued, joined, job_id, job}`); follow
  `GET /api/agent-jobs/:id` until it is `done`, when `job.result` is the sync's own
  `{ok, activities, daily_metrics, …}` (or `{ok:false, error}`). A second POST while a
  sync of the same window is queued or running gets the same job (`joined:true`).
  The job runs on its own lane, never behind a CLI agent job.
- `GET /api/garmin/summary`
- MCP tools: `sync_garmin` (waits and returns the result), `get_garmin_summary`,
  `upsert_garmin_activity`, `upsert_garmin_daily_metric`

Inside the server every path into a sync — the scheduler's 6-hourly pass, the job above,
MCP — goes through one single-flight `syncGarmin()` (`npm run garmin:sync` is its own
process and is not covered): a call for a window already queued or running joins it, and a different
window waits for the running pass to finish before it starts. A pass has a hard
4-minute deadline (`GARMIN_SYNC_DEADLINE_MS`; garmin-connect sets no timeout of its own):
past it, every waiter gets a `timed out` failure (the job ends as an ordinary failed job,
MCP answers `{ok:false, code:"timed_out"}`), the status line reads `failed: timed out`,
and the next call starts a fresh pass. Stopping the job (`POST /api/agent-jobs/:id/cancel`)
abandons the pass the same way. An abandoned pass stops before its next write.

The connector stores token files under the data volume so rebuilds keep the session.
If Garmin changes login, MFA, or anti-automation behavior, the unofficial connector may
fail. The normalized tables and API are deliberately separate so an official Garmin API
adapter can replace it later without changing the coach model.

## Data Model

- `garmin_sources`: connector state, mode, status, cursor, and token JSON if needed.
- `garmin_activities`: normalized Garmin workouts, deduped by provider external id.
- `garmin_daily_metrics`: normalized all-day/recovery metrics by date.
- `activities.source/external_id`: mirrored Garmin activity row so existing calendar,
  streak, and cardio-load behavior keeps working.

### Full dataset (migrations v22–v23, v45–v46)

The sync mines the rich response Garmin already returns plus a handful of the
connector's internal endpoints. **Every field is best-effort and null-safe** —
each lives in its own `try/catch`, so a missing endpoint (or a device that doesn't
record a metric) degrades that field to `null` rather than failing the sync. The
full provider payloads are preserved in `raw_json` for re-derivation while a day is
recent. Once a daily-metric row is older than 30 days (the sync only ever rewrites the
last 14), the nightly maintenance pass strips the per-minute time series nothing reads
back — `sleepMovement`, `wellnessEpochSPO2DataDTOList`,
`wellnessEpochRespirationDataDTOList`, `sleepHeartRate`, `sleepStress`,
`sleepBodyBattery` and `hrvData` under both `sleep` and `fullSleep` (the richer
sleep read the sync falls back to; same shape), and `hrv.hrvReadings` — and keeps
everything else: every summary object (`sleep.dailySleepDTO`, `fullSleep.dailySleepDTO`,
`hrv.hrvSummary`, the daily `summary`, `weight`, …) and `trainingReadiness`. The
row's `updated_at` does not move, and a manual re-sync of an old day restores the full
payload until the next night. Activity payloads are kept whole. When a night's pass
compacts more than five rows it gives the space back: a WAL checkpoint, a
`VACUUM`, and a second checkpoint (in WAL mode the `VACUUM` writes the rebuilt file
into the WAL, which would otherwise stay that size).

The internal endpoints key on the account's GUID-style **displayName**. The sync
resolves it from the package's profile call, falling back to the social-profile
endpoint and then the activity payloads' `ownerDisplayName`/`ownerId` — a null
displayName no longer silently skips the entire daily-summary block (the bug that
left stress, body battery, calories, HR extremes, SpO₂, respiration, intensity
minutes, floors, and distance all null). Internal `client.get(...)` calls log a
warning on unexpected failures (URL + message) so a wrong-path vs device-doesn't-
report endpoint is diagnosable rather than invisibly degrading. The experimental
skin-temperature endpoint is disabled by default because the underlying connector
prints Garmin's 404 before Cairn can quiet it; set `GARMIN_SKIN_TEMP_ENABLED=1`
to test it on a device/account that is known to report the metric.

`garmin_daily_metrics` now captures, where the device/account reports it:

- **Sleep architecture**: total + deep/light/REM/awake/nap minutes, restlessness,
  average sleep stress, sleep score. (from `getSleepData`)
- **Daily telemetry** (`daily_telemetry_json` on `garmin_daily_metrics`): a compact
  read of fields the same payloads already carry, so the coach does not have to
  open `raw_json`. Sleep bedtime and wake (`HH:MM`), time in bed, sleep efficiency,
  awakenings, sleep heart rate above resting, REM/deep/light shares and their
  qualifiers, Garmin's sleep-need target and tonight's next target, breathing
  disruption when it is not `NONE`. HRV weekly average, 5-minute high, and the
  balanced baseline band. Stress rest / low / medium-high shares. Overnight Body
  Battery recharge and the activity drain. Lactate-threshold and max heart rate
  from the heart-rate-zone payload already fetched for the activity pass. The
  coach summary surfaces the latest night as `recovery.sleep_analysis`, plus
  `hrv_baseline_band`, `hrv_weekly_avg_ms`, `hrv_5min_high_ms`, `stress_rest_pct`,
  `stress_med_high_pct`, `lthr_bpm` and `max_hr_bpm` when that night has them.
  Bedtime drift is the spread of the last seven bedtimes on a 24-hour clock
  (23:45 and 00:15 are 30 minutes apart), and only once three nights exist.
- **Heart**: resting HR, daily max/min HR, last-7-day avg resting HR. (sleep + daily summary)
- **HRV**: overnight average + status (balanced/unbalanced/low). (`getSleepData` + `/hrv-service`)
- **Stress & Body Battery**: avg/max stress, body-battery high/low/charged/drained.
- **Respiration & SpO₂**: avg/min/max respiration, average + lowest pulse-ox.
- **Skin temperature**: overnight skin-temp deviation, opt-in via
  `GARMIN_SKIN_TEMP_ENABLED=1` until the endpoint is verified for the account.
- **Energy & movement**: steps, distance, floors, active/total/BMR calories,
  moderate + vigorous intensity minutes.
- **Fitness**: VO₂max (running + cycling), training readiness, training status,
  acute load, fitness age. (`/metrics-service`; fitness age from the dedicated
  `/fitnessage-service/fitnessage/{date}` endpoint — the maxmet payload only
  carries VO₂max.)
- **Runner performance** (migration v45): race-time predictions (5K / 10K / half /
  marathon, in seconds), endurance score, hill score, and a training-load-balance
  feedback phrase. (race predictions, endurance score, hill score, and the
  training-status aggregate under `/metrics-service/metrics/...`)
- **Body composition**: weight, body-fat %, muscle mass, body water %, bone mass,
  BMI, visceral fat. (from `getDailyWeightData`)
- **Richer sleep**: when the package's `getSleepData` returns a reduced DTO,
  `sleep_score` / `avg_sleep_stress` / `restless_count` are gap-filled from
  `/wellness-service/wellness/dailySleepData/{displayName}`.

### Reading Cairn's own echo back (duration, calories, HRV status)

Cairn writes strength sessions back to Garmin (below), so part of what the sync reads
is Cairn's own shell activity — and two Garmin fields do not mean the same thing there
as on a watch recording. The rules live in `src/repo/garmin-authorship.ts`, which the
sync, the exporter and the repair migration all read:

- **Duration.** A run or a ride is timed by `movingDuration` (it drops the time spent
  standing at a crossing). A **strength** activity, and anything Cairn authored, is
  timed by the elapsed `duration`: on those, "moving" time is the summed length of the
  ACTIVE set slots, so a 34-minute session with rest between sets came back as 6
  minutes on the training log. Reconciliation carries the same rule — a shell Cairn
  created may LENGTHEN the session's blob but never shorten it below the session's own
  measured span, while a watch recording's own duration always stands.
- **Calories.** Garmin auto-calculates a figure for a manual activity that has no heart
  rate and flags it `isAutoCalcCalories`; on a Cairn shell that is a constant 65.534 —
  a number nobody produced. Once the exporter prices the shell (below) its calories are
  Cairn's OWN estimate echoing back. Either way any calories on a Cairn-authored
  activity read as **absent**, never as a measurement. An activity the athlete entered
  by hand keeps Garmin's estimate: that one is still theirs.
- **Day energy.** Garmin adds every MANUAL activity's calories above resting to the
  day's summary: `activeKilocalories = wellnessActiveKilocalories (watch-measured) +
  burnedKilocalories (non-watch: manual entries, imports)`, `totalKilocalories = bmrKilocalories +
  active`, and each manual activity adds `max(0, kcal − fullDayBmr/1440 × minutes)` to
  `burned` (verified live). So `garmin_daily_metrics.active_calories` /
  `total_calories` are stored **net of Cairn's own shells**
  (`src/repo/garmin-shell-energy.ts`, migration v113): the shells' share is
  `Σ max(0, shell kcal − fullDayBmr/1440 × minutes)` (a shell's kcal is the ledger's
  `calories_sent` first, then the synced payload), capped at `burned` and `active` —
  never all of `burned`, which also carries the athlete's own non-watch energy. The
  subtracted amount is `cairn_shell_kcal`, beside the raw `burned_calories` /
  `wellness_active_calories`; it is recomputed from the raw summary on every sync, so a
  re-sync never subtracts twice. When the share cannot be told (no full-day BMR rate, a
  shell with no calories on record yet) the stored net values are left as they are,
  never overwritten with Garmin's gross ones. Only the sync writes these three columns;
  the manual daily-metric REST/MCP writes drop them. The law this keeps: the estimate Cairn sends Garmin never moves Cairn's own
  TDEE.
- **HRV status.** `hrv_status` stores only `balanced` / `unbalanced` / `low` / `poor`.
  Garmin also sends `NONE`, which is the watch saying it has no status yet; anything
  outside the documented set is stored as NULL, so absence looks like absence.

An activity Cairn authored is identified by the marker in its own NAME (` · Cairn`),
never by physiology or by the local ledger — the ledger can lose an id, and a watch
strength recording with no heart rate is indistinguishable from a shell by rank alone.

### Sleep the watch never sent

A device that stops reporting sleep is neither a Cairn bug nor an athlete failure, and
Cairn already handles the absence correctly everywhere (a missing night is ABSENT,
never a bad night) — which is exactly what makes the gap invisible. `sleepNightsMissing()`
counts the nights in the last week no source reported, and the sync line says so once
when at least three of seven are missing. A coverage fact, never a nag, and it counts
EVERY source: a night Apple Health supplied is a night that is not missing.

### One pass, one invalidation per date

A sync writes dozens of efforts onto a handful of days. Each write used to pay its own
training-cache bump, guarded day-read invalidation and daily-session reconcile, so a
100-activity pass ran a hundred day-read rebuilds, most of them against a half-written
picture. The activity loop now collects its touched dates in a `GarminSyncDeferral` and
pays them once per date after the strength reconcile (`newGarminSyncDeferral` /
`flushGarminSyncDeferral`, `src/repo/activities.ts`) — what the daily-metric writer has
done since it was written. The surviving compare reads the pass's FINAL state, so a
decision the sync genuinely moved still retires the cached read.

`garmin_activities` now also captures per-workout body reaction: moving time,
elevation loss, aerobic + anaerobic training effect (and label), cadence, power
(avg/max/normalized), speed, ambient temperature, activity-level VO₂max, and the
**HR time-in-zone breakdown** (`hr_zones_json`, one bounded detail call per recent
activity — see `GARMIN_HR_ZONE_LIMIT`, default 20). Migration v46 adds list-payload
richness (`steps`, `avg_stride_len`, `min/max_elevation_m`, `lap_count`) plus
**running dynamics** (`avg_ground_contact_ms`, `avg_vertical_osc_cm`,
`avg_vertical_ratio`) and the per-activity **training load** — the last three come
from one bounded `/activity-service/activity/{id}` detail call per recent activity
(`summaryDTO`), since the list payload omits them.

Running dynamics are read from the LIST payload (`avgGroundContactTime`,
`avgVerticalOscillation`, `avgVerticalRatio`); the detail call only fills what that
left empty. Until 2026-10-02 they were written from the detail call alone, whose
`summaryDTO` answered null, so the three columns were empty on every run — migration
v117 refilled them from the stored `raw_json`.

### A run's shape (migration v117, `src/repo/run-structure.ts`)

A summary hides how a run was built: six hill repeats with walked recoveries average
to an easy-looking heart rate. Two sources carry the shape:

- **Segments** — `splitSummaries`, already in the list payload: warm-up, the work
  bouts of a structured workout (count, total time, distance, climb), recoveries,
  cool-down, and the run/walk detection. Stored normalized as `structure_json`, with
  `gap_speed` (grade-adjusted speed) and `body_battery_delta` beside it. No extra call;
  v117 backfilled every stored activity.
- **Laps** — `/activity-service/activity/{id}/splits` → `lapDTOs`: each lap's time,
  distance, pace, grade-adjusted pace, avg/max HR, climb, cadence and power, stored as
  `laps_json`. One call per endurance activity with more than one lap, bounded by
  `GARMIN_LAPS_LIMIT` (default 20), and skipped once stored — a saved activity's laps
  never change. Older runs get laps only if they fall inside a later sync's window.

What reads it:

- The coach's run line (`recent-cardio.ts` → "RECENT RUNS & CARDIO") carries a short
  **shape** note — work bouts, recoveries, walking, grade-adjusted pace on a hilly run,
  and each work rep's time, pace and HR once laps exist. `read_training_window` carries
  the same note per activity.
- The **`read_activity_detail`** coach read (`src/brain/read-tools.ts`) returns one
  activity in full — every lap, the segments, HR time in bands, running form, power,
  Body Battery change, stated effort, the personal HR model's read, and
  `fit_telemetry` when the activity file was parsed — so chat, the day read and
  conferences can look inside a run only when a question turns on it.
  Garmin's training effect, its label and its EPOC load never ride there.
- The recent-run line carries a short cue from that same object when it is
  present (`drift +3.4%`, `neg split -1.8%`, `NP 285W`). The full record stays
  on `read_activity_detail`.

### Deep `.FIT` telemetry (migration v136)

`parseFitActivity` reads the record stream (message 20) into `fit_telemetry_json`
on `garmin_activities`. It is null when the file has fewer than ten moving
samples (a manual strength shell). Fields:

| Field | Meaning |
|---|---|
| `aerobic_decoupling_pct` | First-half vs second-half efficiency drift (power/HR, else speed/HR). Null under 20 minutes, or when either half has fewer than 30 paired samples. |
| `efficiency_factor` | Normalized power / average HR, else average speed in m/min / average HR. |
| `hr_first_half`, `hr_second_half`, `hr_drift_bpm` | Heart rate either side of the elapsed midpoint, and the difference. |
| `pace_fade_pct` | Speed change first half to second. Negative is a negative split. |
| `normalized_power_w` | 30-second rolling-mean power, raised to the fourth, averaged, then the fourth root. Needs 30 power samples. |
| `cadence_avg_spm`, `cadence_cv_pct` | Running cadence at or below 120 is doubled to steps per minute. CV is the coefficient of variation. |
| `ascent_m`, `descent_m` | Altitude gain and loss after a 3 m hysteresis, from enhanced altitude when the file has it. |
- The **hard read** (`personalRunRead`, `run-intensity.ts`): a run executed as a
  structured interval workout (≥3 work bouts, ≥2 recoveries, ≥6 min of work) is
  quality work, the same standing as a title that names it — unless its own work laps,
  read against the athlete's easy line, were all easy.

No second-by-second HR stream or GPS track is fetched or stored.

Tunables: `GARMIN_SYNC_DAYS` (activity lookback, default 30), `GARMIN_SYNC_LIMIT`
(activity count, default 100), `GARMIN_HR_ZONE_LIMIT` (per-activity HR-zone fetches,
default 20), `GARMIN_DETAIL_LIMIT` (per-activity detail fetches for training load +
running dynamics, default 20), `GARMIN_LAPS_LIMIT` (per-activity lap fetches, default
20). Daily wellness is fetched for the most recent
`min(days, 14)` days.

**When it syncs.** The scheduler runs a full pass about every six hours; a failed
pass retries after 30 minutes, doubling per consecutive failure up to six hours. In
between, a **light arrival check** asks Garmin for its five newest activities — one
list call — every `GARMIN_LIGHT_CHECK_MINUTES` (default 120; `0` turns it off) between
`GARMIN_LIGHT_START_HOUR` and `GARMIN_LIGHT_END_HOUR` local time (default 06:00 through
22:59). Only when that list names an activity Cairn has not stored (or one of today's
whose duration or distance changed) does it run a small two-day pass; otherwise it
writes nothing. Opening the app asks the same question (`POST /api/garmin/check`), at
most once every five minutes however often the app is foregrounded. A check that fails
rests the light check for an hour. The connector refreshes an expired Garmin token only
after Garmin refuses a call; the refreshed token is written back to the token files
(atomically, keeping their permissions), so the next check starts with a valid one
rather than paying the refusal and the two sign-in calls again.

A pass that brings nothing new changes no data: an unchanged activity or day keeps its
stored row and timestamps, and the HR model is not rewritten when it comes out the
same. It still records its own receipt — the last-sync time and status Settings shows,
and the source's last-sync stamp — but the cached Today read and the coach context are
not keyed on that receipt, so a quiet pass (full or light) leaves both warm while
Settings and the "synced … ago" line read the true time.

A strength activity is offered to the narrative job until that job has finished for
the activity's current version: each session records, per activity, the version its
job completed (`settled_activity_versions` on the session's Garmin blob). A new or
revised activity, a second strength activity on a day that already has a narrative,
and one whose job was lost to a restart or an agent that gave nothing back are offered
again on the next pass (and at boot); an unchanged, settled one is not. With
enrichment off nothing is ever settled, so each pass re-runs the deterministic part
only.

The coach receives a compact summary (it never sees the raw rows):

- recent activity volume by type, with hard/long sessions + their HR zones / training effect
- each recent run's shape (intervals, walking, grade-adjusted pace, work reps), with
  every lap one `read_activity_detail` away
- sleep (with deep/REM), resting HR, HRV + status, stress, Body Battery, respiration,
  SpO₂, skin-temp deviation, training readiness, VO₂max + training status, and body
  composition where available
- runner performance: race-time predictions, endurance score, hill score, and the
  training-load-balance phrase (latest non-null) where available
- source status (which source, and whether it is connected — the last-sync time lives in Settings)

## Strength Write-Back (Cairn → Garmin)

<p align="center">
  <img src="../media/screens/21-garmin-feed.png" alt="Cairn sessions in the Garmin Connect app's activity feed" width="280">
  <br>
  <sub>Sessions logged in Cairn, in the Garmin Connect app's own feed — each named after its Cairn day.</sub>
</p>

Garmin is the INPUT for runs, sleep and recovery, and that stays true. Strength is the
one thing that also travels the other way: an athlete who lifts with Cairn on their
phone had a blank strength history on Garmin, and one who started the watch got a
recording with no exercises in it. So a **finished** Cairn strength session is pushed
back as that day's exercise sets (`src/garminExport.ts`), in one of three shapes:

1. **Cairn-only** (no watch activity that day) — Cairn creates a manual strength
   activity (`POST /activity-service/activity` — the `/manual` suffix 405s; the body is
   the web app's own DTO shape, with `startTimeLocal` as the athlete's wall-clock time)
   and writes the sets onto it. The activity is mirrored into `garmin_activities` and
   reconciled, so the day shows ONE strength activity and a later real sync of the same
   id updates that row.
2. **Parallel** (Cairn sets AND a same-day Garmin strength activity) — the sets are
   written onto the EXISTING watch activity, in place. Never a second upload: the
   watch's heart rate, duration and calories are the physiology worth keeping, and a
   duplicate activity would double-count the day everywhere Garmin aggregates.
3. **Garmin-only** (`sessions.garmin_json.cairn_sets_authoritative === false`) —
   Garmin's own detected sets are the truth for that day and are never overwritten.

And one repair: if a manual activity was created and the watch's own recording of the
same workout syncs afterwards, the sets move onto the watch activity, the manual shell
is deleted, and `export` retargets to the watch id. The day ends up with one activity.
Heart rate and calories rank *which* watch recording is the richer home; they do not
gate the move — a watch activity with no HR still owns the day.

**Retraction.** If the work a session described disappears — every set deleted, or every
mapping lost — whatever Cairn already pushed is now wrong, so it is withdrawn, but only
on a carrier Cairn made: a manual shell is deleted outright and the export record
cleared, while sets that landed on a watch recording stay there (its own slot labels
cannot be restored) and the export record is kept with a `_watch_kept` skip reason.

**The endpoint is UNOFFICIAL** — `PUT /activity-service/activity/{id}/exerciseSets`, on
the same undocumented connectapi surface the read path already uses. The PUT body
mirrors the GET envelope exactly, `{activityId, exerciseSets}` — omitting the top-level
`activityId` 400s ("Activity ID should not be Null in the Exercises Object"), a shape
only a live canary run against a real account could confirm. Every slot also carries an
`exercises` list, empty on a REST slot: Garmin answers a slot without one with a bare
500 (`NullPointerException`). Every failure is
therefore a quiet no-op: the Cairn log is the record of truth and a write that didn't
land costs nothing but a later retry (**Retries**, below). A create that lands and a PUT
that then fails is remembered locally so the retry writes onto the same activity rather
than inventing a second one.

**Slot times are UTC.** A shell's slots start when the session started, on the first pass
and on every retry. The synced row's `start_time` is Garmin's `startTimeLocal`, a
wall-clock time with no zone, so a watch recording's is converted before it is used.

**When a write errors.** A 500 (or a 404) on the exerciseSets PUT is looked into before the
job gives up, each call on a 15 s deadline: read the sets back, and if they already say what
was sent (movement, reps, load) the write landed; else PUT once with the sub-names dropped;
else ask for the activity itself. Only a 404/410 there means it is gone. An empty shell
Cairn made in an earlier job and that is gone is replaced, once. A watch recording, or a
shell whose sets had landed, was removed by a person: it gets a `tombstone` and nothing is
made, written or deleted until they send the session again. A failure names its step
(`put_sets`, `create`, …) in the log, on the result and on the diagnostic row.

**Retries.** `sessions.garmin_json.export_retry` is the memory of a write that did not
land, and `nextGarminExportRetry` (`src/repo/garmin-export-retry.ts`, pure) is every rule
about it. A failure that belongs to the session counts: five tries, 15 min, 1 h, 4 h and
12 h apart at the least, then it stops. A sign-in, rate-limit, network or timeout failure
does not count: it waits 30 min (2 h on a 429) and stops a week after the first one. Until
the wait is over an export makes no Garmin call. A changed session or a new home for the
sets starts the count over; a landed write removes the record. It is bookkeeping: no
session read or prompt carries it.

**A create is never repeated blind.** `create_unconfirmed_at` is set before the create is
sent and cleared by its answer. While it stands no second shell is made; a sync that read
the session's day afterwards settles it, by adopting the marked shell it found or by
finding none. Neither an edit nor a resend clears it, so for a session older than the usual
window run a sync that reaches its date (`days`, up to 180).

**FILL vs REPLACE.** When writing onto a watch activity Cairn first GETs the existing
`exerciseSets`. If the watch recorded *exactly* as many plausible ACTIVE slots
(duration ≤ 600 s) as Cairn logged sets, the exercise/reps/load are written INTO those
slots — the watch knows *when* each set happened, which is evidence Cairn does not have
— and REST periods are left exactly as they were. A timed hold overlays its logged
duration onto the slot. A mismatch (three logged sets onto an eight-set watch session)
is REPLACE: one ACTIVE slot per Cairn set. With more than one set, and a session span
longer than those ACTIVE slots, REST slots are interleaved in the gaps so ACTIVE and
REST durations add up to the span — Garmin Connect sums both into moving time, and
ACTIVE-only slots made a full workout look like ten or fifteen minutes. One set, or a
span already filled by the ACTIVE slots, stays ACTIVE-only. FILL is unchanged: the
watch's own REST slots stay as recorded. A positional fill of the first N would
relabel the wrong lifts.

**Shell calories.** A manual shell has no heart rate, so Garmin would show its 65.534
placeholder. After the sets land, the exporter prices a shell **Cairn authored** — never
a watch recording — with `PUT /activity-service/activity/{id}` carrying only
`{activityId, summaryDTO: {calories}, metadataDTO: {autoCalcCalories: false}}` (verified
live: name, duration, start time and exerciseSets are untouched). The number is
`src/repo/strength-energy.ts`: gross kcal = MET × canonical bodyweight (as of the
session's date) × working hours, MET from the 2024 Adult Compendium — 3.5 (02054, general),
5.0 (02052, loaded squat/hinge compounds at least half the working sets), 5.8 (02055,
paired/circuit set density) — with working time capped at `sets × 3.5 + 8` minutes so a
session left open is not billed. No bodyweight or no working set means no write. What was
sent is `export.calories_sent`; calories are their own check beside the sets fingerprint,
so an unchanged session still gets a pending calorie write. The sets receipt is recorded
first and the calorie PUT runs after it on whatever is left of the job's budget, so a
failed or slow calorie PUT never fails the sets export — it is simply retried on the
next pass. A 404/410 marks the shell `calories_refused`, and it stops being owed.

**Lookback.** `finishSession` exports the session just finished. A Garmin *sync* only
enqueues finished sessions from the last 7 days, so turning the (default-on) toggle on
does not silently backfill a month of history into the athlete's Garmin calendar. Beyond
that it offers only what a write already failed for: any session with a retry record that
has not stopped, and one from the last 30 days left as an empty shell by an older version.

### Backfilling history

The 7-day lookback is a guard, not a limit: an athlete who *wants* their whole Cairn
strength history on Garmin gets it explicitly, through `POST /api/garmin/export-backfill`
(MCP: `garmin_export_backfill`, `src/garminExportBackfill.ts`). It is batched and
**dry-run first**.

A dry run (the default) touches no network and enqueues nothing. It walks the eligible
finished sessions **oldest first** — `since` / `until` scope the window, `limit` caps the
batch (default 25, clamped 1–100) — and reports for each one its date, set count, how
many sets actually map onto the FIT catalog, the lifts that don't, the linked watch
activity if there is one, the activity the sets would land on (`target_activity_id`), the
shells it would withdraw (`surplus_activity_ids`), the prior export record, and `planned`:
`unchanged` / `fill_or_replace` / `create` / `retarget` (the sets move onto the watch's own
recording and Cairn's shells are withdrawn) / `drop_surplus` (nothing is rewritten; only a
surplus shell is removed) / `skip_no_mapped_sets`. `estimated_kcal` is the session's
energy estimate and `calorie_write_kcal` the calories a Cairn shell would be set to
(null for a watch recording or when the ledger already holds that number) — an
`unchanged` session can still owe one, and APPLY enqueues it for that write alone;
`calorie_writes` counts them. `total_eligible` and `remaining` say how
much history is left to walk.

`planned` and `predicted_fingerprint` are a PREDICTION. `planned` **calls the exporter's own
target decision** (`planGarminExportTarget`) rather than restating it — a second copy of
those rules is how a preview starts lying about retargets and orphaned shells — but a watch
recording can sync or a set can be edited between the preview and the job, in which case
`exportSessionToGarmin`'s answer wins. It stays the single authority; nothing here writes to
Garmin itself.

`{apply: true}` enqueues every session that is not `unchanged` or `skip_no_mapped_sets` as
ordinary `garmin_export` jobs,
oldest first, so the serial enrichment queue paces the writes and Garmin's calendar fills
forward in time.

`{refine_unmapped: true}` additionally hands the movements in the batch to the agentic
`exercise` enrichment pass (the prompt carries the FIT candidate shortlist;
`applyExerciseEnrichment` validates the pick). **Two cohorts qualify**, reported with a
`reason` in `refine_candidates` / `refine_queued`:

- `unmapped` — the catalog could not place the lift, so it is silently missing from every
  export.
- `never_enriched` — `exercises.enrichment_status IS NULL`: the row was created before the
  background cleanup was wired up, so its name was never canonicalized and its group and
  equipment were never classified. An install of that vintage carries a tail of raw names
  ("Seated leg press - machine", "Single arm DB pulls"), and tidying one is often exactly
  what lets the catalog place it on the next pass — so a mapped-but-unenriched lift is a
  candidate too. The job is idempotent and the rename is identity-guarded, so re-queuing
  costs nothing.

Queueing goes through `queueExerciseEnrichment`, which stamps `enrichment_status` to
`pending` and enqueues, and it is gated on both `enrich_enabled` and `apply` — spending an
agent is a real action a dry run must not take. A dry run still lists both cohorts in
`refine_candidates` and stamps nothing.

The toggle and the credentials gate the whole run: with either missing the result is
`{ok:true, skipped:"export_disabled"|"garmin_not_configured"}` — the exporter's own
vocabulary.

**Mapping.** Garmin's strength model is a two-level FIT enum (a category such as
`BENCH_PRESS` plus an optional sub-exercise such as `BARBELL_BENCH_PRESS`), and an
unknown member 400s the whole payload. `src/repo/garmin-exercise-map.ts` resolves a
Cairn name against a checked-in catalog (`src/garmin-exercise-catalog.json`, 1527 rows
across 47 categories) — exact, hand-checked alias, token-key, fuzzy, or category-only —
and never invents an enum. The ALIAS step exists because FIT names some movements
nothing like the gym does and no amount of token overlap will bridge that: a Pallof
press shares not one word with "Cable Core Press", which is FIT's own name for exactly
that hold. `GYM_NAME_ALIASES` is a short table of identities a human checked, keyed by
the expanded token set (so "Single-Arm DB Pull" and "single arm dumbbell pulls" are one
entry) and valued by a catalog DISPLAY name; an entry whose target is not in the
catalog is dropped at load and a contract test asserts there are none. A
merely-similar lift belongs in the agentic shortlist, not here. The pair is stored on `exercises.garmin_category` / `garmin_exercise` /
`garmin_map_status` at insert, with no agent involved, so write-back works on a fresh
offline install. The long tail the catalog cannot place is offered to the `exercise`
enrichment agent as a shortlist it must choose from (or return null for), validated
again by `isValidGarminRef` before it is stored. A lift that still has no mapping is
simply left out of the payload; if NOTHING maps, the export is skipped whole. On a 400
the PUT is retried once with the sub-names dropped, since a bare category is always
legal.

Weight on the wire is **grams**. Cairn's encodings survive: a negative weight (assist)
and a null (bodyweight) both send no load at all, and a timed exercise sends a duration
with no reps.

**The receipt.** A lift the catalog cannot place is left out of the payload, and that
used to be silent — a 14-set session landed as 8 on Garmin with nothing anywhere saying
so. Every write now records `exported_sets`, `skipped_sets` and `skipped_exercises` on
`sessions.garmin_json.export`, and the session's Garmin card says it in one quiet line
("8 of 14 sets on Garmin · Pallof Press, Reverse Pec Deck have no Garmin name yet").
A write that landed whole says nothing: a receipt for complete work is noise. The
counts are refreshed even on an `unchanged` pass, which costs no network, so a record
written before the receipt existed heals itself. To resolve the tail, hand the
movements to the agentic pass with `POST /api/garmin/export-backfill`
`{apply:true, refine_unmapped:true}` (below).

**Idempotency.** A successful write is recorded on `sessions.garmin_json.export` as
`{ activity_id, source: "watch"|"manual", fingerprint, exported_at, mode }` plus the
receipt. The fingerprint is a stable hash of the ordered logged sets and their mapping
**plus the session's own title and duration**, because those two are in the write as
well — the shell's name IS the session's title and its duration IS the session's
duration. So a re-finish, a re-sync or a scheduler pass over an unchanged session skips
before touching the network, while editing one rep, renaming the day or correcting the
duration re-exports IN PLACE, onto the same activity id. The re-export rewrites the
sets. On an existing manual shell it also PUTs
`{activityId, summaryDTO: {duration}}` so a corrected length replaces the minutes
stored at create; that PUT is best-effort and a failure never fails the sets export.
A watch recording's duration is left alone, and a brand-new shell already received
its duration on the create POST. The activity name is still only set at create.

**Toggle.** You → Your data → Garmin (the Sources screen) → Garmin Connect → "Send finished strength sessions back
to Garmin" (`settings.garmin_export_strength`, default ON; also settable via MCP
`set_settings`). Off, nothing is ever written. The work runs on the serial enrichment
queue as the `garmin_export` kind — enqueued by `finishSession` and by `syncGarmin` for
finished sessions in the sync window — and is deliberately independent of
`enrich_enabled`, since it is deterministic and involves no agent.

**When a write stops landing.** Every failure is a quiet no-op by design, which left a
persistently failing PUT invisible: the Cairn log looked complete, Garmin held nothing,
and the only trace was a log line nobody reads. Each attempt now records a
`diagnostic_events` row (`source: worker`, `kind: garmin_export`, fingerprinted by
error class so a day of timeouts is one issue with a count) and a one-line status on
`settings.garmin_last_export_status` / `garmin_last_export_attempt_at`
(`src/repo/garmin-export-telemetry.ts`). The status answers for every session, not the last
one to run: `failed: <class>` while any is still being retried, `stopped: <session date>`
for 30 days once one was given up on, else the ok line. The sync line and the Settings
toggle read that status and say so once — "Last Garmin write failed 2h ago · it tries again
on its own", or that the session didn't reach Garmin and Cairn's log has all of it — never
more than once, and never as a demand. For a stopped session Settings adds "Send again",
which posts the backfill below for that one day. A skip that only waits writes no
diagnostic row. The two configuration skips
(toggle off, no credentials) write neither: a feature that is switched off is not an
outcome.

## Official Garmin API Request

A single personal account reads through the Personal API key above. Garmin's
Connect Developer Program is the right official path for any shared,
team, organization, or commercial deployment. Position the deployment truthfully:
if it is a private pilot, say that; if it is a wider hosted product, do not
borrow the private-pilot language below.

Example private-pilot application framing:

> Cairn is a private, internal training and wellness coaching application used by our
> company team and invited coworkers. It combines user-authorized Garmin activity and
> recovery data with manually logged strength training, nutrition notes, and training
> goals to provide individualized coaching recommendations. Garmin data is used as an
> input signal for workload, recovery, endurance activity, and body metrics; users can
> review and export their data, and no Garmin data is sold or used for advertising.

Ask for these APIs:

- **Activity API** for run, cycling, MTB, walking/hiking, cardio, and strength activity
  summaries plus FIT/original activity files where available.
- **Health API** for all-day metrics: sleep, heart rate/resting HR, stress, Body Battery,
  steps, calories, body composition/weight, HRV if available to the program.
- Optionally **Training API** later if Cairn should send structured workouts back to
  Garmin. Do not ask for this in the first request unless planned write-back is real.

Ask for these scopes/data categories:

- Activity summaries: id, type, sport/subsport, start time, duration, distance, elevation,
  calories, pace/speed, average/max HR, training effect/load, device metadata.
- Activity detail/FIT files: for richer run/cycle/MTB analysis and strength-set parsing
  where Garmin records it.
- Daily wellness: sleep duration/score/stages where available, resting HR, HRV/status,
  stress, Body Battery, steps, active calories.
- Body metrics: weight and body composition when users have supported Garmin data.
- Webhook or push delivery if Garmin supports it for the approved API set; otherwise
  daily/incremental polling.

Answers Garmin will likely care about:

- **Audience:** the actual deployment audience, such as one self-hosted user,
  invited pilot users, employees/coworkers, or a hosted user base.
- **Consent:** each user explicitly connects Garmin and can disconnect at any time.
- **Purpose:** personalized coaching, training-load awareness, recovery guidance, and
  goal progress. No ad targeting, resale, or third-party data brokerage.
- **Storage:** encrypted/token-protected server-side storage in a private deployment;
  least-privilege access; local/self-hosted deployments where applicable.
- **Retention:** user-controlled deletion/export; delete Garmin-derived records on
  disconnect if requested.
- **Security:** HTTPS, private network or authenticated deployment, secrets outside git,
  audit logging for sync jobs, and no raw credential sharing.
- **Scale:** expected initial and later user counts. For a private pilot, say so
  directly; for a public or hosted service, describe that honestly.

Suggested "why Garmin" answer:

> Garmin provides the activity and recovery context that manual gym logs cannot capture:
> outdoor runs/rides, MTB duration and elevation, daily sleep/recovery, resting heart rate,
> HRV, stress, and active calories. Cairn uses those signals to adjust coaching advice to
> the user's declared focus. For a strength-first user, Garmin mainly informs fatigue and
> conditioning load; for a runner or cyclist, Garmin activity trends become central and
> strength training supports the endurance plan.

Do not overstate medical use. Cairn should be described as fitness/wellness and coaching
support, not diagnosis, treatment, or clinical decision-making.
