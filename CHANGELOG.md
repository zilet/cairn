# Changelog

All notable changes to Cairn are documented here. The project follows [Semantic
Versioning](https://semver.org/) for tagged releases.

## [2.10.0] — 2026-12-22

Tell Cairn what you're planning, even when it might not happen, and your training makes room.

### Added

- **Plan a day, a trip or "a ride or two".** Say "skiing Monday to Wednesday next week" or "a hike on Saturday" to your coach, and it goes on Horizon. A question, a what-if or a memory never does.
- **Maybes.** "It may be called off if there's no snow" keeps your lifts exactly where they are until you know. Horizon shows the days with a dashed outline, and each day shows both versions.
- **"It's on" and "Not happening".** Say it in chat or tap it on Horizon; both can be undone. When it's on, those days belong to the activity and no lift on them counts as missed. When it's off, every day still ahead goes back to what it was. A synced or logged outing also counts as "it's on".
- **An easier start after days on your legs.** After two or more active days in a row, your heavy leg day trades places with a later one that week when it can. No set is dropped, and it never moves closer to a race.
- **For connected apps.** Planned activities can be read and changed over the API and MCP.

### Changed

- **On a ski day, skiing comes first.** A run due the same day is offered as optional.
- **A morning departure is a day at home.** Leave the hotel by noon, and that day keeps its own lift.

### Fixed

- **The coach says a trip is on, moved or off only when it is.** A sentence that contradicts what's saved is corrected before you see it.

This update adds one table and changes nothing you have saved. General guidance, never medical advice.

## [2.9.1] — 2026-12-22

### Added

- **Check your picture key in Settings.** Settings, Automation now has a Picture key card. It shows which Gemini key is in use and whether Google accepts it. "Save and check" asks Google first, and a rejected key never replaces the one you have. You can also remove a saved key.

### Changed

- **Pictures resume right after a new key.** Attempts that failed with the old key no longer hold new ones back.
- **A saved key that can't be read says so.** Cairn asks you to add it again instead of quietly using the server's own key.

## [2.9.0] — 2026-12-22

Your big lifts in large numbers, a coach that keeps its word, and safer rules for eating less and for coming back to running.

### Added

- **Big lifts on Train.** Under today's workout, your main lifts show their estimated max in large numbers, with one line on where each is heading and the goal if you set one. Bodyweight lifts show reps. A lift done a new way (paused, slower, another grip) starts its own number instead of looking like a loss.
- **"Swap the third one", for today.** A swap you ask for in chat lasts the day, and the coach asks once whether to make it permanent. Say "make it permanent", alone or beside another request, and it stays, with your plan's usual sets.
- **A lift moved to other equipment keeps its own history.** Swap a cable raise for a dumbbell one and each keeps its own numbers.

### Changed

- **Coach suggestions stay fresh.** A suggestion is judged by the facts it rests on, not by everything that changed since. Fewer good ones are lost, overlapping ones become one question, and one that no longer fits ends with a reason.
- **One long chat costs less.** The coach gets a sized slice of the conversation and looks up the rest when it needs it, and what rarely changes is reused between messages where your AI provider supports it. One thread can stay open for good.
- **Next week has one answer.** The run list, the build and Horizon show the same figures, assuming you finish the runs still due this week.

### Fixed

- **Eating less has limits.** A lower calorie target suggested by the coach never goes under your safe floor, drops at most 250 kcal, and waits two weeks between steps. It does not land while there are signs you are eating too little, even if you say yes, and the coach says why. A number you set yourself is left alone.
- **No jump after easy weeks.** The first full week back returns to a level you have already run well and holds there; it no longer adds a new longest run on top.
- **Easy weeks are called easy.** A build week without a harder run no longer says "race-pace work".
- **The coach does not claim what did not happen.** A sentence saying a lift was changed is checked against what was really saved.
- **Kilograms on the charts.** The strength and bodyweight charts show kg down the side when you use kg.
- **Background coaching off means off.** With it off, the monthly team review waits and starting the server asks no AI for the day's read.

This update adds two database steps. The second re-reads strength goals whose numbers Cairn worked out itself; goals you typed are not touched. General guidance, never medical advice.

## [2.8.1] — 2026-12-22

### Fixed

- **Strength sessions Garmin refused.** Garmin had started answering finished sessions with a server error, leaving an activity there with no sets in it. Rests now go out with the empty exercise list Garmin's API expects, and a session that was refused is sent again on its own.

## [2.8.0] — 2026-12-22

The next two weeks on one screen, calmer Today and Session pages, and a coach that hears "I'm ill".

### Added

- **The next two weeks at a glance.** Horizon opens on this week and next: each day's lift or run, with trips and your own dated plans drawn over the days they cover. It works with or without a race.
- **Plan something, in one place.** One door on Horizon (and on a day's page) puts a trip or a one-off day on the calendar, in your words. Limits worth knowing: a trip shows as a band over its days and does not yet say which of them you ski or ride; a one-off day ("ski day on Saturday") is a label on that date, not training, so it moves no run and no lift by itself. Ask the coach if you want the week shaped around it.
- **Drop a lift goal, and bring it back.** Say "drop my squat goal" or use the goal's own row. Your plan and history stay as they are, and "bring it back" restores the goal with its first target and start point.
- **Tell the coach you are ill and the plan eases.** A cold, flu, fever or stomach bug you name in chat goes on your timeline. Training eases from that day for five more, and lab reads keep it in mind for two weeks. Say it is over and it closes at once. Somebody else's illness, cold weather and a vague "a bit off" change nothing. This is general guidance, never medical advice.
- **A race plan that fits the runner.** Weekly distance and the longest run now follow your race, how many days you run, your pace, your age and whether you want a time or just to finish. The week you are in and the build's weeks come from one calculation. Limit worth knowing: before this week's runs are in, next week's listed runs can read shorter than the build does; they grow as you log. If you are losing weight on purpose, a marathon build is smaller and its longest run stops at 26 km; a half or shorter is planned as usual.
- **Steady running between races.** If running supports your other training, the weeks between builds hold a level that keeps most of what you earned, and find it again after time off.

### Changed

- **A week counts the runs you owe.** An optional run is named beside the figure ("5 of 15 km, one run optional") and never counted against you.
- **Today has one block for what is done.** Finished work sits together in one order, and what the team changed is one line.
- **Session opens at the work.** Finished lifts fold to one line each, so the next set is at the top without scrolling.
- **Train shows the week first.** Movements sit on one row each and next week is open to look at.
- **Old results step back on You.** A result that has been replaced is drawn smaller, and scans are shown as pairs so the change is the thing you see.
- **Ski, snow and paddle days are called what they are.** The day's read names the sport instead of "cardio". After a hard run, a caution speaks about what is left of the day, not the run you already did.
- **Distances in your units, trip days named.** Endurance numbers follow your units on every screen, and a day inside a trip says so.
- **A little faster to open.** The add-exercise form and Train's Energy read load when you open them, and Today no longer waits on its debrief before painting. Both are saved for offline use; on the first tap right after an update with no connection, "+ Add exercise" asks you to try again.

### Fixed

- **Strength sessions reach Garmin, or say why not.** A session Garmin refused is sent again in a form it accepts, and one that cannot go says it stopped. A session with nothing left to send no longer reads as failed.
- **An illness always ends.** Only your own illness holds back added work, an open one stops easing after its days are up, and an old one no longer reopens a recovery week you turned down.
- **Pregnancy and food care follow what you actually said.** Only a plain ending ends a pregnancy and a scare never does; a loss or a birth is filed on its own date; a stricter number from your care team holds at once; and a "no" that only corrects a detail keeps the protection.
- **A lift back at its best holds.** Getting back to your best load one set short no longer drops the target.
- **Chat checks goal claims too.** A reply that says a lift goal was dropped or restored is held to what was saved.
- **Asking for the day's plan settles a set still being checked,** so the card you get is the current one.
- **A morning read that would say the same words keeps its place,** instead of being rewritten with a new time.

### For contributors

- Served bundles drop a repeated `window` export block where the same names were just assigned to `globalThis`; per-module outputs keep both for sandboxed tests.
- Two new lazy bundles (`add-exercise`, `energy`); the eager budget is unchanged in total.
- The session smoke ignores Chrome's refused `navigator.vibrate` on scripted taps, and nothing else.
- No schema change in this release.

## [2.7.1] — 2026-12-22

Today is ready almost as soon as you save something.

### Changed

- **Today loads several times faster after a save.** Saving something now refreshes only the answers it changed, and Cairn gets Today ready in the background before you open it. Saving a set no longer waits for the day to be worked out again. An open in the very same moment as a save or a restart still takes longer.
- **Once you have trained, the whole app says so.** The coaching focus could still say "keep today easy" after the Brief had moved on to "today's already covered". The focus, the cards beside it and what the coach is told now all start from the day being done. On a day you trained while ill or run-down, the focus no longer leads with protecting recovery; tomorrow's read still does.

### Fixed

- **One protein number, whatever the timing.** A weigh-in saved just before or just after a restart could settle a different target for the next weeks. A new target now counts only what was measured before that day, and one you already have stays as it is.

### For contributors

- A browser test or perf run that is stopped or killed takes its Chrome and its server with it, and the offline session tests really cut the connection.

## [2.7.0] — 2026-12-22

Cairn fits itself to the person: food and protein targets that follow their body, health and habits, training that fits their equipment and week, a team that answers from what it recorded, and one answer per fact on every screen.

### Added

- **A protein number worked out for you.** Cairn weighs body weight, body composition, muscle goals, age, training and health, and shows one number everywhere with its reason. A large change arrives in small steps, each with Undo. Your own number, or your clinician's, is respected as yours.
- **Food targets that take health seriously.** Say you are pregnant, breastfeeding, have kidney disease, an allergy or a past eating disorder and targets follow at once: no automatic calorie cut where one could harm, a kidney-safe protein limit, and allergens kept out of ideas along with the dishes that hide them. When something is unclear Cairn asks one short question, and puts it once more at most. Taking a protection away (an allergy, a kidney limit, an eating disorder, a care team's number, or an age under 18 that jumps by more than a birthday) is confirmed first, and Cairn says what it removed so you can put it right in words. "I'm not pregnant" and "I stopped breastfeeding" act at once and are told. A number in a visit note is held to the same rules.
- **Foods you leave out stay out.** Cairn keeps them out of ideas and plans and offers one stand-in, once.
- **Training that fits what you have.** A stated equipment list now decides the card: a lift you cannot do gets the nearest movement of the same pattern, or is named as sitting out. "No equipment" and "resistance bands" are understood, and a gym or an empty list behaves exactly as before.
- **Only weights you have.** Say "dumbbells up to 25 lb" or "one 16 kg kettlebell" and nothing Cairn writes goes past it. At your heaviest, reps carry the lift, then slower sets. A plan already past it comes down with Undo, and a heavier set you log after saying it raises the limit, on the same day too. A set logged before you said it does not. Your partner's weights, a set you did, a wish or a doctor's advice is not a limit, and if your log shows more than you said, Cairn asks once before changing anything. When it can't tell how heavy yours go, it asks ("Is 50 lb the heaviest your dumbbells go?") and keeps no limit, nor says it has one, until you say yes. "Yes, for two weeks" holds for two weeks.
- **A bodyweight ladder.** With no weight to add, two sessions at the top of the range earn a harder version of the movement, and two short ones step it back, with Undo. Riskier versions (upside down, anchored feet, pistol squats) always wait for your yes, and are not offered at 65 and over or when your age is not known.
- **Balance and bone work beside your training.** From 65, or when you have told Cairn about thin bones or falls that are about balance (not a crash off a bike), a short optional block sits beside the card. A new week brings it; an existing plan is asked once. It is never counted and never replaces a lift.
- **Cairn for people who don't lift.** Say "I don't lift" and lifting leaves the welcome, the screens and the schedule. Asking to start brings it back.
- **Your no is remembered.** "No nordics" in chat stops Cairn offering them, and only a clear request counts as a yes to a riskier movement.
- **Ask the team what it did.** Chat answers for the team from what the team recorded, moves a session or a run in your words, and undoes a food taken off the log.
- **Noticed things are held as questions.** An insight that needs more evidence says what would settle it, and is followed until it is.

### Changed

- **Much faster to open.** Today paints from its last frame with sets just saved already on it, and a read is kept until something it was built from changes.
- **Running you cut back by choice holds.** No rebuild, reset or climb until you change it or a race build opens.
- **Leg days keep off the eve of a hard day.** Skiing, long rides and mountain days count, as key runs already did.
- **HRV and resting heart rate are judged against your own range.** A broad population range is used only until Cairn knows yours.
- **Evidence behind the coaching is dated and reviewed.** Training and nutrition sources carry a review date.

### Fixed

- **The week you asked for stays the week you asked for.** Today's lift moves off its weekday only when most of that day's muscles are still deep in recovery, and no swap may put two leg days together or legs on the eve of a hard day. A session you placed on a day yourself stays there.
- **An easy day never costs you strength.** Lighter work Cairn asked for no longer counts as getting weaker, so it cannot lower your weights, and a lighter-week question left unanswered eases nothing and closes by itself after a week.
- **No session goes missing from the week.** When your plan fits your lifting days, a swap or a session done out of order moves the others around it, so every session still gets its day.
- **One day, one answer.** The day picked in the morning stands until you train, change the plan or ask again, and every screen names the same one. A workout that lands while the read is being written moves the day and its words together.
- **What you say you have to train with outranks your old log.** Only lifting done after you said it can add to the list.
- **A move that stacks the same work on two days says so.**
- **A recovery week is light everywhere.** Session, Today and Train show the same eased doses however the page is opened, and nothing beside them asks for more.
- **Sets logged offline land on the card they were lifted from.** A set always queues behind its own session.
- **Chat checks what it says it did.** Most replies that say your plan, food targets, recovery week or food log changed are checked against what was really saved, and corrected when they don't match. It no longer calls a saved fact or number unsaved.
- **The team's assisted-lift changes are read as assistance,** so they are no longer refused as invalid. A refused change now records why.
- **A session says why, or something calm.** "Day 2." is no longer given as a reason.
- **No stale checkpoints or broken sentences.** Lifts you have stopped training, and checkpoints with nothing to test, ask for no re-test, and shortened text ends at a word and shows that it was shortened.
- **Easier to read and tap.** No sideways scroll, readable labels and 44 px targets across the app.
- **Health words stay private.** The goal check and coach memory are kept off the phone's disk, and the day read never names a pregnancy or a condition.
- **The JSON export includes every table you own.**

## [2.6.2] — 2026-12-20

Updates Cairn's Gemini API model defaults, refreshes all four coaching CLI pins, and keeps live CLI model catalogs fresh on long-running servers.

### Changed

- **Latest Gemini API defaults.** Artwork generation now defaults to **Nano Banana 3** (`gemini-nano-banana-3`, $0.0336/1K image), and artwork concept canonicalization plus food-photo macro analysis now default to **Gemini Helium** (`gemini-helium`). Requests to Gemini Helium and Gemini 4 models omit `temperature`, pass explicit low/minimal `thinkingLevel` settings, ignore `thought` parts when parsing JSON, and include billed thinking tokens in spend telemetry.
- **Updated coaching CLI pins.** Pinned **Claude Code** to `2.1.353`, **Codex** to `0.179.0`, **Antigravity (`agy`)** to `1.6.1`, and **Grok** to `2.0.25` with verified archive checksums and refreshed disk-space estimates.
- **Fresh live model catalogs.** Added a 6-hour TTL (60 s for empty probes) to cached CLI model listings so long-running instances pick up newly released server-side models without restarting, added on-demand refresh (`GET /api/agents/:name/models?refresh=1` and MCP `list_agent_models` `refresh: true`), and raised the parsed catalog cap from 50 to 100 entries.

## [2.6.1] — 2026-12-18

A calmer, tighter experience across Ask, Today, Intake, Session, Horizon, and You — including meal-as-context in Ask, one-row quick-add staples, activity debriefs, DEXA comparisons, and cleaner health result arrival.

### Added

- **Meal-as-context & calm quick-add rail in Ask.** Recent meals attach cleanly to the Ask composer (`Dinner ×`) with a single horizontal scroll rail of same-meal staple chips that tucks away while you type and never stacks over the "usual around now" rail.
- **Today move notices, adjust sheet, and activity debrief.** Plan moves carry inline undo notices on Today, and finished workouts open a concise debrief.
- **Health result arrival, 3-layer imaging, and DEXA compare.** Newly uploaded lab and imaging results land with clearer context, DEXA scans compare cleanly across dates, and You surfaces key records first.
- **Session ergonomics, Horizon week shapes, and trend table polish.** Faster set repeat actions during lifting sessions, clearer weekly shapes on Horizon, and cleaner body-metric trend tables.

### Fixed

- **Truth-core accuracy.** Blood pressure two-series handling, optional long-run compliance, unit-drift cleanup, and insight theme deduplication.

## [2.6.0] — 2026-12-17

Garmin sync moves to official Connect Personal API reads in a hybrid architecture with deep `.FIT` run telemetry, full sleep and recovery physiology, accurate strength-session durations on Garmin Connect, and hardened container secret storage.

### Added

- **Garmin Connect Personal API + hybrid sync mode.** Configure a Personal API key in **Settings → Devices → Garmin** (or `GARMIN_PERSONAL_API_KEY`) for fast range reads of daily summaries, sleep, HRV, Body Battery, weight, VO2 max, biometric HR zones, and raw `.FIT` files. When both the Personal API key and a Garmin Connect login are configured, Cairn runs in `hybrid` mode: primary reads use the official Personal API, while a bounded, non-blocking gap-fill pulls the proprietary Garmin metrics that the Personal API does not expose (`training readiness`, `training status`, `endurance score`, `hill score`, `race predictions`, and opt-in `skin temperature`) and keeps two-way strength session export working.
- **Deep `.FIT` activity telemetry.** Endurance activities downloaded from Garmin now parse raw `.FIT` record streams (zero new npm dependencies) to compute aerobic decoupling (`Pa:Hr`), efficiency factor, first- vs. second-half HR drift, pace fade, normalized power, cadence average and coefficient of variation, and ascent/descent — stored in `garmin_activities.fit_telemetry_json` (schema v136), backfilled on stored runs, and surfaced in `recent_cardio` and `read_activity_detail`.
- **Full sleep, HRV baseline, stress, Body Battery, and LTHR daily telemetry.** Daily sync extracts bedtime/wake local times and 7-day bedtime drift, time in bed, sleep efficiency %, awake count, sleep average HR and gap above resting HR, REM/Deep/Light percentages and Garmin qualifiers/feedback, Garmin sleep need and tonight's target, breathing disruption severity, HRV personal balanced band / weekly average / 5-minute high, stress rest/low/med-high percentages, overnight Body Battery recharge, and Garmin LTHR / max HR — stored in `garmin_daily_metrics.daily_telemetry_json` (schema v137) and surfaced in `/api/garmin/summary`, the unified recovery read, and per-day `read_recovery_window` coach reads.
- **Container secret security controls in Settings.** **Settings → Devices → Garmin** displays the active sync mode (`hybrid`, `personal_api`, `legacy`, or `unconfigured`), whether stored credentials are encrypted at rest (`CAIRN_SETTINGS_SECRET_KEY`), and one-tap **Clear saved key** / **Clear saved password** actions.

### Fixed

- **Strength sessions pushed to Garmin Connect show accurate duration and rest periods.** Exported strength sessions now interleave `REST` slots between working sets, guard `deriveSessionDurationMin()` against batch-logged short spans and left-open multi-hour sessions while preserving explicit or watch-recorded durations, and update `summaryDTO.duration` when re-exporting an existing manual Cairn shell.
- **Strict token file permissions.** Both the Personal API bearer token cache and legacy Garmin OAuth token files (`oauth1_token.json`, `oauth2_token.json`) are written atomically and enforced to `0600` inside a `0700` `DATA_DIR/garmin-token` directory.
- **Refreshed bundled clinical evidence review window.** Updated the offline clinical evidence and guideline packs (`2026.12.1`) so bundled citations stay fresh through June 2027.

## [2.5.9] — 2026-12-08

### Fixed

- **A back-off set is no longer called your working weight.** After 115 × 10 on a lat pulldown card written at 105, a lighter 108 × 8 drew "the log keeps it as the working weight". The line now speaks only when no heavier set in the session already reached the rep range; the next session was always judged at the heavier load (115 here), so only the line was wrong.

## [2.5.8] — 2026-12-04

Fixes the Grok sign-in, which hung after the `2.5.6` update to Grok Build v2.

### Fixed

- **Grok sign-in no longer waits forever.** `grok 2.0.9` opens with a "Choose a sign-in method" menu when it runs on a terminal and prints no link until Enter, so Settings → Agents sat on "Waiting for the sign-in page…". The in-app sign-in now runs Grok with its input off the terminal (`login_stdin: "none"` in `agents.json`), which skips the menu and prints the link at once.
- **An unset `XAI_API_KEY` no longer reads as a key.** The compose files pass provider keys through as `KEY=${KEY:-}`, so an unset one reached the CLIs as an empty string, and `grok 2.0.9` answered "You are using XAI_API_KEY." instead of using its own sign-in. Cairn now drops a blank `XAI_API_KEY`, `ANTHROPIC_API_KEY`, `OPENAI_API_KEY` or `CLAUDE_CODE_OAUTH_TOKEN` before it starts any agent CLI.

### Changed

- **A sign-in that shows no link says so.** After 20 seconds with no sign-in page, the dialog says it is taking longer than usual and unfolds the CLI's own window, so a question the CLI is asking is no longer hidden under "Show details".

## [2.5.7] — 2026-12-04

Updates `cross-spawn` to resolve critical advisories alongside the `2.5.6` coaching CLI updates.

### Security

- **Updated `cross-spawn` to `7.0.7`.** Addresses `GHSA-ghv9-86vm-4v8m` and `GHSA-m6qr-m48x-3xhh` in shipped dependencies (`npm audit --omit=dev` reports 0 vulnerabilities).

## [2.5.6] — 2026-12-04

All four coaching CLIs are updated to their latest releases, including Grok Build v2.

### Changed

- **Updated coaching CLI pins.** Pinned **Grok** to `2.0.9` (unified `agent-host` feed, with `https://grok.com/product/build/install.sh` as the HTTPS fallback), **Claude Code** to `2.1.337`, **Codex** to `0.174.0`, and **Antigravity (`agy`)** to `1.5.24`, with updated disk-space estimates and v2 cleanup paths.
- **Upgrade past older CLI channels.** `install-agent-cli.mjs` now checks the version left behind by a first-party updater and falls through to Cairn's pinned binary when an older channel stays behind (such as upgrading an existing `grok 1.x` install to `2.0.9`).

### Fixed

- **Grok v2 structured output.** Disabled `--json-schema` on `grok` (`structured_output: null`), which `grok 2.0.9` rejects under `grok login` (Cursor-managed inference); Grok now runs every op cleanly via Cairn's prose output contract and schema acceptance checks.

## [2.5.5] — 2026-11-30

A workout's sets and finish can no longer get stuck on the device behind a rejected skip.

### Fixed

- **Workout logs stuck behind a rejected skip.** Tapping ✕ to remove an exercise you added mid-session also sent a skip with no exercise name, which the server refused. That refusal was parked under **Logs that need attention** and held every later set and the session finish on the device until it was discarded by hand. The remove button no longer sends a skip, and a refused skip or restore is now dropped instead of blocking the rest of the workout; one already parked by an older version is released on the next sync.

## [2.5.4] — 2026-11-28

Adding a passkey on a newly paired Apple device handles synced iCloud Keychain passkeys cleanly, and Settings → Devices always lets you add passkeys from other devices or security keys.

### Fixed

- **Synced passkeys on newly paired devices.** When a device already shares a passkey via iCloud Keychain (or another synced passkey manager), Cairn now recognizes the `InvalidStateError` / already-registered response instead of showing a generic failure, closes the post-pairing offer calmly, and confirms your existing passkey is ready to use.
- **Adding passkeys from other devices.** **Settings → Devices** keeps the passkey button available even when the current device already has one (**Add another passkey**), so you can add a passkey from another device, password manager, or security key, and syncs passkey removals via the WebAuthn Signal API when supported.

## [2.5.3] — 2026-11-28

Chat replies start streaming sooner, mid-session exercise additions settle cleanly, and the coaching CLIs run leaner.

### Added

- **Mid-session exercise additions.** You can add or ask for an exercise in the middle of a workout and undo or remove it cleanly without losing the session.

### Changed

- **Faster chat first-token streaming and fallbacks.** Chat turns trim overhead before the first token arrives, and fallback agents stream replies instead of waiting for the full response.
- **Leaner CLI handling across providers.** Refreshed CLI flags and package pins for Claude, Codex, Antigravity, and Grok.
- **Antigravity telemetry and non-blocking startup probes.** Updated Antigravity runtime support with live progress and telemetry, and cached CLI startup probes so boot never blocks on discovery.

## [2.5.2] — 2026-11-27

Train › Program opens with one fewer request.

### Fixed

- **Program opens in one trip.** The movement and muscle read added in 2.5.0 asked for itself
  after the page had already painted, so the movements arrived a beat late over a slow
  connection. It now arrives with the rest of the page.

## [2.5.1] — 2026-11-26

The bars along the bottom of the screen stay on the bottom edge after you come back to the app.

### Fixed

- **Bottom bars after a return to the app.** On an installed iPhone app the tab bar could sit in
  the middle of the screen after you came back to it, and the rest timer could drift up and
  scroll with the page during a session. The tab bar, rest timer, save bar and toast now hold the
  bottom edge.

## [2.5.0] — 2026-11-25

Cairn used to grade your lifts one by one and ask you what to do about each. It now coaches the
way a good coach does: it watches the movement and the muscle, makes the small calls itself, tells
you what it did, and leaves you an Undo.

### Added

- **Progress by movement and muscle.** A press is a press whichever bar you used today. Swapping
  an exercise no longer resets its history, and a lift you have not done in weeks is resting, not
  stalled.
- **The coach acts instead of asking.** An earned recovery week, a load step, an extra set, a
  move to a new rep range and an accessory rotation land by themselves, each with a reason and a
  one-tap Undo. Trip days, returning pain, stale holds and coverage gaps settle the same way, so
  Today keeps only what needs you.
- **One ladder for a plateau.** When a movement stops climbing, the coach picks the next lever in
  order: wait, rep range, effort, volume, then a variation. At most one structural change a lift
  a week.
- **Lifts and runs as one week.** Running and lifting are planned against each other, and for a
  strength-led athlete running never excuses the legs from their work.
- **Your road on Horizon.** The road covers the whole journey, with a step for each week walked
  and dated stones for what you did. A lift goal follows its movement through a plan swap and
  shows the next mark for your own build.
- **Calories for each day.** Every day's number follows the plan and the work you logged, the
  meal plan sizes each day to it, and a week strip shows how fuel is going. Food guides explain
  themselves and name their sources.
- **Reps goals, mobility checks and chat that can look things up.**

### Fixed

- **One lift, one name.** A spelling can no longer split a lift into two histories.
- **Evenings stay today.** Block weeks, recovery-week decisions, the training calendar and "this
  week" reads counted the day in UTC, so after early evening they could read a day ahead. They now
  use your local day.
- **A saved set stays on screen.** Coming back to the app no longer repaints the log without sets
  the server already has, and a cold open of a session is faster.
- **A press slot takes a press.** Flat-press and overhead-press slots no longer accept a lift from
  another movement.

### Changed

- Node 26.13.1 and dependency updates.

## [2.4.3] — 2026-11-17

Horizon shows every lift goal in one row, and a low blood pressure that is simply your level
stops asking for a recheck.

### Changed

- **One Strength row for every lift goal.** "Where you stand" shows a single Strength row with a
  thin track for each lift goal and one line counting how many are rising, holding or drifting
  back, instead of only the first lift on the board.
- **Weight no longer appears twice.** "Since you started" leaves weight out while the weight goal
  row shows below it, and the freed place goes to up to two lifts whose working load rose.
- **A low blood pressure can be your level.** A low reading that repeats on separate days, agrees
  with itself, stays at or above 90/50 and fits regular aerobic training or weight loss now reads
  "expected with your training" and raises no watch note. A symptom you logged, a related blood
  finding or a blood-pressure medication keeps the ordinary read.
- **A lighter recheck.** One low reading your training or weight loss already explains asks for
  one more reading on another day, not a week of them, and the home protocol now says to measure
  before coffee, food or exercise.

## [2.4.2] — 2026-11-17

Horizon opens on what the week is for and what you have already built, the team behind your plan
is visible, and several health reads now agree with the newest evidence.

### Added

- **A new Horizon landing.** The page leads with the week's purpose, and with the countdown only
  inside eight weeks of a race. "Since you started" shows up to three measured before-and-afters,
  each with a small picture, and a race you just ran leads it for four weeks.
- **Goals show their direction.** Each goal draws start, four weeks ago, now and goal on one track
  with a plain direction word, and opens its detail on a tap.
- **Your team this week.** Up to three seats (Strength, Run, Recovery, Fuel, Body, Heart) say what
  each did, what it expects and how its last call landed. Every change the coach makes is
  attributed to a seat.
- **One "Ahead" strip.** The road and "Next up" are one strip: the next four weeks get half the
  width, and every mark is listed and links to its page.

### Changed

- **A blood-pressure reading is a snapshot until it repeats.** One reading says "one reading so
  far" and how to repeat it properly at home. Weight loss and regular aerobic training are named as
  the expected reason for a lower number. It becomes worth raising with a doctor only beside a
  symptom you logged, a related blood finding or a blood-pressure medication. A low reading no
  longer receives advice meant to lower pressure, and a single high reading no longer triggers diet
  and training levers.
- **Lipids read the newest draw.** A newer direct LDL replaces an older calculated one, and non-HDL
  is taken from the newest panel that measured its parts.
- **A marker's direction follows a clear recent reversal** instead of a multi-year line.
- **One number for a lift's "now".** Standing, the strength journey and Horizon all read the best
  of the last three sessions, so a light day is not lost capacity.
- **A phase's starting body fat is the estimate as of its start date**, from measurements when
  there are any and from height, weight and age when there are none.
- **One weeks count to a race** on every surface.
- **A logged meal's receipt keeps up.** Once the nutrition details land, the chat message says so
  instead of still promising them.

### Fixed

- Text cut at a decimal point or mid-word, raw decimals in activity notes, "V2" in sport labels, the
  season chart's weight unit, a block title naming a finished race, and a VO2max read that missed
  the current value.

## [2.4.1] — 2026-11-16

### Changed

- **The weight you worked at decides the next step.** A lift's working weight is the heaviest load
  at which a set reached the bottom of the rep range, and the reps and reserve that earn a step are
  read at that load. A lighter set taken for more reps no longer earns a step at a heavier weight,
  and a single heavy set under the range no longer counts as the working weight. Estimated max
  still drives trends and records.
- **A hold says its real reason.** When the top set capped the range but was a grind, the card says
  that instead of naming the other sets.

## [2.4.0] — 2026-11-16

The session listens while you train: a logged set gets a line back, an earned push day carries a
reach on the card, and a stray tap can no longer drop a lift.

### Added

- **A line after a logged set.** When a set clears the range, caps it, beats the card, is your best
  ever or completes the card, the lift's card says so in one sentence. The line survives a refresh,
  goes when the set behind it is deleted, and a best-ever set is announced once, not twice.
- **A reach on a lift whose top set earned it.** On a push day, a lift held only because one set was
  short of the count can still carry the day's challenge top set, priced from what you logged.

### Changed

- **Skipping a lift takes two taps.** The first tap arms the skip; a second within three seconds
  confirms it.
- **A lighter opening set is working work.** An opener one step under the card that is as hard as
  the card's floor set fills one missing set instead of making a strong session read as short. Reps
  past the range count as exceeding the card only at the card's load.
- **The step a set line names is the step the plan will take.** It asks the progression engine and
  names a number only when the engine is stepping.
- **Easy bodyweight work is a light dose.** Sets logged far from failure weigh less in the acute
  muscle read, and core work no longer credits other groups.

### Fixed

- **A reason on the plan no longer outlives its evidence.** A change's reason is dropped once the
  lift has been logged after the day it was written about.
- **A hold during a cut no longer claims a fuel story it cannot back.** Only a cut that is actually
  holding or reducing says so.
- **A hold your log has outrun says the number the plan moves to.** The plan caught a 36 s hold up
  to 50 s while the reason still said "add 4s".

## [2.3.3] — 2026-11-12

Today's session is one fact everywhere, the coach can build and open it from chat, a single low
morning trims the day instead of cancelling it, and the checks that guard a release run in about a
quarter of the time.

### Added

- **Build and open today's session from chat.** Ask the coach for a session and it lands on Today
  and in Train; the reply carries a Start / Continue button beside a quiet Undo. Asking to start
  opens today's session and never replaces one you already began.
- **Supersets read as one named group.** Paired lifts are drawn together with the partner named,
  instead of a bare "Pair" pill.
- **Watch form.** An exercise's detail links to a YouTube search for its form.
- **The week strip tells the truth about past days.** Off-plan work is marked, and a past plan day
  that was not done fades.

### Changed

- **One open session, on every surface.** Today, Train, the Brief and every start path read the same
  open-session fact, and the Brief's headline names the session you chose.
- **A single low morning is the dose, not a rest day.** One short night, one low HRV night or a low
  readiness reading trims the day on a stated training day; rest is reserved for readings that agree
  with each other. A good check-in lifts a readiness-only easy read one step. The readiness score
  alone never trims a whole session's volume.
- **Your plan's sets are the default.** A train read keeps the plan day's sets unless there is a
  named, current reason to trim; lifts you asked for today are never deferred or trimmed; a card that
  had to defer lifts says so in one line.
- **Supersets a shared gym can run.** Two lifts a group, one fixed station a pair, three pairs a
  session. A name that could be a machine or a free weight is treated as unknown and never paired by
  the server.
- **Race day keeps its identity.** A caution on race morning is said plainly beside the race, never
  as a lifting card.
- **A session's time estimate is the work on the card.**

### Fixed

- **A session tap never strands you.** A session open on another device now says who holds it and
  offers a way through; every refusal settles to somewhere you can go; an empty session can be
  discarded.
- **"Train anyway" keeps what you asked for.** A plan day's lifts are never silently dropped, and a
  same-day request keeps its sets.
- **A session the coach confirmed in chat shows up on Today.** A session turn no longer also applies
  a separate plan change for today.
- **A pasted note plus a question gets its answer.** A message that carried a document and asked
  for the coach's view could come back as one line saying nothing reached the plan. The note is
  recorded and the answer stays.
- **Log more lands in the session**, an offline start says so in one line, and a day logged without
  a card opens through the same path.
- **Endurance logged before you adopted a card is not graded against that card.**
- **A week-strip day is tidier.** A selected day shows one ring, off-plan work is a solid plus badge
  with the plus on its centre, and a run and a ride share one line.
- **Today's lift line names only the lifts on the day**, and the stacked-days count is stated
  truthfully.

### Internal

- **Faster checks.** The browser smoke runs its routes and workflows side by side (about 49 s to
  11 s) and the per-route perf budget runs through a job pool (about 12 min to under 2 min, with a
  26 s byte-only update). Test files run as direct processes, skip the per-test database wipe when
  nothing was written, and the runner reports test counts and fails a file that exits clean without
  a summary.

## [2.3.2] — 2026-11-12

### Changed

- **Cairn asks Garmin far less often.** The background check for a new activity now runs every two
  hours in waking hours instead of every 15 minutes; opening the app still checks straight away (at
  most every five minutes), so a finished workout is there when you look.
  `GARMIN_LIGHT_CHECK_MINUTES` still sets the interval, and `0` turns the background check off.

## [2.3.1] — 2026-11-12

### Fixed

- **A Garmin sync with nothing new is quiet for real.** Garmin returns an activity's fields in a
  different order on each fetch, so the stored payload looked changed and every row in the window was
  rewritten on every full sync — re-checking each strength workout and discarding the cached Today.
  Payloads are now stored in a stable field order.
- **Heart-rate zone boundaries survive a re-fetch.** A later fetch of a finished activity's zones comes
  back without boundaries and without the zones no time was spent in; the stored boundaries are kept.

## [2.3.0] — 2026-11-11

Housekeeping: lighter coach prompts, quieter and quicker Garmin sync, agents that fail faster and are
retried less, and cleanup after 2.2.0.

### Changed

- **The coach looks things up in one run more often.** An everyday / deep agent order in Settings is
  now a preference, not a pin: when a coach turn can read on demand, a signed-in CLI that calls the
  reads natively (Claude, Codex) goes ahead of one that relaunches for every read, still in your
  order among themselves. An agent you name for the turn, or a chat route, is never reordered.
- **A coach message is lighter.** The coach's prompt no longer offers actions the server would refuse
  for that message (a calorie target, a push stance, a pain note and the like are offered when your
  words ask for them), drops the retired single-run edit and repeated rules, and names its lookup tools
  instead of describing each one again — about 12 KB less per message, with the unchanging part first.
- **Background coaching work has a shorter leash.** Insights, meal plans, swaps and recipes, plan
  proposals, memory passes, exercise and marker reconciles and the health synthesis stop after
  2.5 minutes (4 for the long plan, meal-week and lab documents) instead of 5, so a stuck CLI frees
  its slot sooner.
- **Finished Garmin activities show up within minutes, and a sync with nothing new stays quiet.**
  Between the six-hourly passes, Cairn asks Garmin for its newest few activities every 15 minutes in
  waking hours (and when you open the app, at most every five minutes), and pulls the last two days
  only when one is missing or today's changed. A failed pass retries after 30 minutes instead of six
  hours. A pass that brings nothing new rewrites no rows and no longer throws away the cached Today
  or the coach's context; only Settings' last-sync time moves. A strength activity's narrative is
  written once per version of the activity instead of on every pass. Daily Garmin payloads older
  than 30 days drop the per-minute series nothing reads (summaries stay), nightly.

### Fixed

- **The Brief stops wasting an attempt on calling an open day "done".** A day with a run logged but
  the lift still ahead used to draw a "done" read the server then threw away (most failed Briefs in a
  week). The agent is now only offered the kinds that can pass for that day, and is told plainly when
  what's logged is context rather than the day's work.
- **A Brief whose agent keeps failing is no longer retried on every open.** After a failed attempt,
  that day's read waits 30 minutes before asking the agent again; a new read you ask for, a change
  in what the day is, and the morning warm still go straight to the agent.
- **Settings → Agents no longer stalls the server.** The agent list and each agent's info line read
  cached sign-in and version checks (or wait briefly for one in the background) instead of running
  a CLI inline; each CLI's `--version` now runs once per check instead of twice.
- **Checking whether a meal-plan refresh can run no longer advances the agent rotation.**
- **"Say hello" on the connect step is now counted in the agent stats.**
- **A reply cannot claim a lifting change when only the run days were saved.** "…and Thursday's
  squats are lighter too" beside a saved run move is replaced with a plain line that the lifting plan
  did not change; a run move that merely mentions a lift ("…so it doesn't sit on Thursday's squats")
  is left alone.
- **Unnamed watch sets parked on a session survive a sync**, and are dropped when their activity is
  no longer part of that day.
- **A refreshed Garmin sign-in token is saved**, so the next check does not refresh it again.
- **Tests no longer fail in the hour before midnight across a daylight-saving change.**

### Removed

- The Garmin summary's `source` no longer carries `last_sync_at`, `sync_cursor` or `updated_at`
  (REST and MCP); Settings and the sources list still show the last sync.

## [2.2.0] — 2026-11-11

The coach looks things up instead of being handed everything: chat sends a small core (who you are, today, this week) and reads the rest on demand, through native tool calls where the CLI can be confined to them. Run days can be moved for one week without touching your usual week. Migrations 131–132 (additive columns); back up first.

### Added

- **The chat coach reads on demand.** A coach message used to carry about 200 KB of context with
  lookups discouraged. It now carries a lean core, and the coach reads history, progression, labs,
  nutrition, recovery, decisions and the run week when the question turns on them. Four new reads
  (run week, health summary, strength progress, goal progress) make everything that left the prompt
  reachable. `settings.chat_context: "full"` restores the previous prompt at runtime.
- **Native tool calling per CLI.** One read interface, two transports: Claude and Codex call a
  per-run, loopback, read-only tool server directly (Claude on a strict allowlist; Codex with its
  shell removed and a read-only sandbox); Grok and Antigravity keep the JSON read loop. When no
  agent is pinned, a coach turn tries a signed-in native-tool CLI first. Each turn records its
  transport, reads and prompt size.
- **A one-week run move.** "Skip tomorrow's run, do the intervals on Friday" moves this week only:
  next week returns to your usual days, a key run you did not mention is kept, and a session you
  state for the moved week is not shortened by a lighter week. Works for next week too, with Undo.
- **Today's energy in chat.** The watch's active and total calories for today, and each activity's
  own estimate, are stated plainly to the coach.

### Fixed

- **A long ride before the lift counts.** A ride out, a trail loop and a ride home are read as one
  outing; a long or hard one holds the lift's load and removes the heavier top set, and the lift
  line names the ride beside the run. The same hold now applies after a hard morning run on an
  ordinary training read.
- **A headline cannot name a run the week does not hold.** "Day before quality run." survived a
  moved run because rewrites kept the earlier wording; such a sentence is now rejected.
- **A saved run-week change is no longer followed by "no plan change was saved"**, and its receipt
  says whether it is this week only or your standing week.
- **Antigravity replies no longer come back blank** when the CLI reaches for a shell command.
- **A busy server queues a chat turn** instead of failing it or trying another agent.
- **Reconnecting an already signed-in provider** closes the blank tab and says so.

## [2.1.13] — 2026-11-07

A session you plan — in the app or from an AI app over MCP — is on Today whatever the day read says, and bag work, boxing and martial arts are logged as what they are. No migrations; `npm audit` clean.

### Added

- **Bag work, boxing and martial arts are their own sport.** A typed or chatted "10 min bag
  punching session" is logged as boxing, not "other", and loads the shoulders, arms and trunk
  (never a leg day) — ten minutes reads as a light touch. Rowing, paddling, skiing, court sports,
  climbing, yoga and more are named from the text too, and a vague stated type ("other") yields to
  the sport the words name. Saying a sport you have not done yet ("I'll do yoga later") still logs
  nothing.
- **A hand-logged activity can be corrected** — its sport, minutes, distance or notes —
  through `PATCH /api/activities/:id` and the MCP tool `update_activity`. A watch-synced activity
  is left to the next sync.

### Fixed

- **A session you planned is on Today, whatever the day read says.** A session written by you or
  by an AI app over MCP, or a suggestion you accepted, now shows its Start card even on an easy or
  rest morning. Before, the Brief offered only "Train anyway", which then said another session
  owned the day — with no card to open it.
- **The session you chose keeps its name everywhere.** The Plan day shows it before you start
  (not "A rest day. Nothing is planned."), and once logged it keeps your title while still counting
  as that plan day's work.

## [2.1.12] — 2026-11-03

Security upkeep: dependencies, base image and pinned tools brought current, two hardening fixes. No migrations.

### Security

- **Dependencies brought current; `npm audit` is clean again** (it reported 1 critical and 7 high
  advisories). The MCP SDK moves to 1.32.2 (request-validation memory exhaustion, cross-session
  tasks, bearer-token audience), express to 5.3.0 with body-parser 2.4.0 (a compressed-body DoS that
  reached the sign-in doors before auth) and proxy-addr 2.0.8, zod to 4.6.7 (memory exhaustion on
  oversized collections), plus hono, @hono/node-server, fast-uri, ip-address, qs, axios and
  follow-redirects underneath.
- **The image builds on Debian 13 and Node.js 26.13.0** (`node:26.13.0-trixie-slim`, the first
  Node 26 LTS release): bookworm has moved to long-term support, which gets fewer and later fixes.
  CI's Node 26 lane follows; the Node 24 lane stays on the supported minimum, 24.22.1.
- **The sign-in terminal runs xterm.js 6** (`@xterm/xterm` 6.0.0 with the fit addon 0.11.0),
  replacing 5.3.0 under the package name xterm.js has since retired.
- **Fresh coaching-CLI installs get current builds:** Claude Code 2.1.315, Codex 0.166.0,
  Antigravity 1.4.12 (SHA-512s from Google's release manifest) and Grok 1.0.70. Claude Code and
  Codex grew, so their disk checks now ask for 350 MB and 480 MB.
- **CI actions and the Dockerfile frontend are current** (checkout 7.0.1, setup-node 7.1.0, the
  Docker build actions, action-gh-release 3.0.3; `docker/dockerfile:1.28.0`), each still pinned
  to a full commit SHA.
- **The sign-in terminal only answers this origin, even with auth off.** Browsers let any page
  open a WebSocket to another origin, so with no `CAIRN_AUTH_TOKEN` a page you visited could reach
  the agent-login terminal, read its device code and sign a coaching CLI in to an account of its
  choosing. The upgrade now has to come from Cairn's own origin in every mode.
- **Health-record archives unpack safely.** Uploaded exports are extracted in-process with
  symlinks, devices and out-of-folder names refused, and entry and inflated-size caps counted on the
  bytes actually written. Previously the `unzip` tool restored symlinks (a link could hand a file
  from outside the upload to the reader), trusted the sizes the archive declared, and, on the
  agentless backfill path, blocked the server while it ran and left its temp folder behind on
  failure.
- **Supply-chain guards.** npm never resolves a version published less than 3 days ago
  (`.npmrc` `min-release-age`), and dependency install scripts stay off (`allowScripts`). A weekly
  Security workflow re-audits the committed lockfile, verifies registry signatures and re-checks
  the pinned action tags. Dependabot proposes the week's updates with the same cooldown.

## [2.1.11] — 2026-11-02

A finished race is said back, and the days after it read as recovery. No migrations.

### Added

- **Horizon says the race you just ran.** For two weeks after a race whose run is logged, the race
  lane shows the result (distance, time and pace in your units), the easy days left and the day
  full training is back, and the next dated race toward its target — or an offer to set one. The
  Week trail keeps it under "Behind you".

### Fixed

- **A race day's run is named for what it was.** The logged race effort reads "Half marathon test"
  (or 5K, 10K, Marathon) on the week strip and the day page, not the long run its weekday held.
- **A health hold's wording agrees in number** ("while your bloodwork recovers").

## [2.1.10] — 2026-10-31

Train opens fast and still. No migrations.

### Fixed

- **Train's first load is one round with nothing moving.** "This week", the look-ahead and the
  next session's detail arrive in one request that starts before the Train code finishes loading,
  and the placeholder has the landing's own shape, so the page no longer jumps as data arrives.
  The data lands in about half the time it did. CI's per-route performance budget passes again.

## [2.1.9] — 2026-10-31

Your health data in one place, records that file themselves once, and scans that read as their
result. No migrations.

### Added

- **Your data, first on You.** One card lists every source Cairn reads — labs, scans, visits,
  Garmin, Apple Health, body measurements — with what each holds and how fresh it is, one **Add**
  for a file, a photo or pasted text, and at most two gaps that would sharpen your reads. Sources
  moved here from Settings (the old link still works).
- **Duplicates settle when a record arrives.** Every way a record gets in — upload, paste, chat,
  an AI app, a re-read — checks it against what is already on file. Two chart exports of the same
  clinic visit fold into one, the later export's reading standing and the replaced one kept on the
  record. A scan read twice in different words folds only when the coach is confident and nothing
  would be lost.
- **Check for duplicates** on Records shows what would merge and why, including any file it would
  remove, and applies exactly that plan on a tap. Improved rules re-check your records once when
  the new version starts.
- **Intake opens on today** — one home for food.

### Fixed

- **A scan reads as its result**: the headline first, zero values shown, plain labels, newest
  first, one card per scan, and a re-pasted report says "already on file". Lab marker tables
  render on their cards again.
- **Pasted radiology reports** are filed as dated records instead of failing.
- **Deleting a merged record never drops readings another upload still carries.**
- One doctor question from a run of conference notes; agent CLIs stop as a whole process group.

### Changed

- **Faster verification**: checks run as one dependency graph, the suite can split across
  machines (`test/run.mjs --shard=i/n`, `npm run verify:split`), and tests share a compile cache.

## [2.1.8] — 2026-10-22

A Node.js security update, plus a week that adapts to what you logged. One migration (130, a
column on plan adaptations).

### Security

- **Node.js 26.12.1.** The image now builds on `node:26.12.1-bookworm-slim` (Node's October 21
  security release: a Brotli decompression flaw, TLS hostname-check bypasses, and the eMudhra CA
  distrust). CI pins 24.22.1 and 26.12.1, and the minimum supported Node is now 24.22.1.

### Added

- **The week follows your log.** A displaced day moves rather than vanishing, every changed day
  says why, changes made from chat carry a receipt with Undo, and one race countdown reads the same
  everywhere. After a race, a recovery window sized to its distance eases the following days.
- **Search from the header**, a meal composer that tidies up after itself, and your units known
  on first paint (no more km flashing before miles).
- **Instant meal lists.** A plain gram-listed meal logs at once, one row per food; questions and
  corrections still go to the coach. Garmin sync runs in the background with a Stop button.

### Fixed

- **A leg-heavy run no longer quiets an upper-body lifting day.** The Brief leads with the day's
  session after a trained-through quiet morning.
- **Chat and the day read are grounded in what actually happened**: tighter food routing, replies
  checked against the actions that landed, and steadier day reads.
- **Installer tests are hermetic.** They can no longer switch off a real Tailscale Serve mapping or
  reach a real container engine.

## [2.1.7] — 2026-10-17

Chat that understands what you said, day totals you can trust, and a brain that finally learns from
what it changes. One migration (129, a settings column).

### Fixed

- **A message that tells a story gets an answer.** "…did my run two hours after the big steak and
  felt a bit flat" used to be filed as a snack and answered with "Logged". A message that asks a
  question, or describes how something felt, now goes to the coach, which can still log a meal it
  names.
- **The day's running total is the server's arithmetic.** A food you log lands after the reply is
  written, so the coach was adding it up by hand and got it wrong. A sentence that states a day
  total or what is left is checked against the real day, and a wrong one is replaced by the true
  figure. A per-meal figure is never touched.
- **A food amendment is no longer answered with "nothing was written".** "Add 20 g more shrimp"
  updated the meal correctly but the reply was rewritten into "your training split is unchanged".
- **Exercise outcomes finally reach verdicts.** Every exercise expectation had been silenced by
  one trip or injury anywhere in its window, a completion check would have passed almost anything,
  the change's own session was graded against it, alias names never matched their lift, and the
  pain guard read a field filled once in four months. Each is fixed, and every inconclusive verdict
  now says why. Recovery outcomes had never evaluated at all (a column that does not exist).
- **The case conference completes.** Its five specialists all started at once under a spawn cap of
  two, so the late ones spent their whole deadline waiting; a timed-out run kept its permit and ran
  on. Seats now run under the cap, wait politely when the host is busy, and every missing seat has a
  reason.
- **Fewer wasted background runs.** The week-ahead sketch and the quiet insight re-ran seven to
  twelve times a day, mostly after a sync or a restart that changed nothing. They now run when
  something they read has changed, and a failed run backs off.
- **The Brief's adherence measure judges the read, not you.** Old and new verdicts are told apart,
  only the true morning read is judged, a short morning walk no longer cancels it, a morning with no
  overnight data is "unknown" rather than "no harm", and a stated run you ran as planned is not a
  miss.

### Changed

- **The stated week owns the day.** On a stated key-run or lifting day, a soft brake (HRV, resting
  heart rate, load) shapes the dose instead of flipping the day to easy. Rest-grade readiness,
  injury or symptoms, a short night, a health finding, a fueling hold and every other hard floor are
  unchanged, and a learned tolerance widens or tightens from how dosed days went.
- **Effort follows what a wrong answer costs.** Coaching chat runs at medium (low only when you
  ask for quick); the heavy ops run at medium and step up to high only when the server sees a risk
  (open pain, a race window, a new health finding). Measured across four CLIs on tasks taken from
  real misses: nothing that passed at medium needed high.
- **You choose the model per job, and the order.** A coach-only model binding, a class-aware agent
  order, and Gemini 3.8 Flash / 4 Argon work through the Antigravity CLI with a safe effort flag.
  Every run records which model and effort it ran, so a binding that does not reach a spawn is
  visible.

## [2.1.6] — 2026-10-14

Logging a workout on a bad signal stays put, and Cairn sits quietly when it is left open. No
migrations.

### Fixed

- **The session no longer goes blank when a set syncs.** A set saved offline used to bring back
  the loading placeholder over the whole workout for as long as the network took to answer, which
  read as the screen flashing to its background and the interface disappearing. The workout now
  stays on screen and refreshes in place.
- **Nothing redraws under your fingers.** A refresh that arrives while you are typing a weight,
  reps or RIR, or while a finger is on the screen, waits until you finish that entry. The keyboard
  stays up and what you typed stays put.
- **Log works on the first tap.** Tapping Log right after typing used to close the keyboard first,
  the button moved and the tap was lost. Log now registers on the first touch and puts the keyboard
  away once the set is in.
- **Less work while Cairn sits open.** Decorative looping motion (the drifting stones, breathing
  markers) pauses while the window is in the background or untouched for a while, and resumes when
  you come back. Loading indicators keep moving. A saved item that needs your attention shows a
  still dot instead of a pulsing one.

## [2.1.5] — 2026-10-13

A first run that listens, a calmer day one, faster answers from every AI app at the effort each job
actually needs, and releases that cannot ship a broken screen. No migrations.

### Added

- **Meet asks about your running, once.** When someone mentions running or a race, the first
  conversation asks one short question (which days, roughly how far a week) and the answer sets the
  run days and the race build's starting volume. Answers are read only as said: "not Mondays",
  "Mon–Fri", a long run's distance and a race's distance never land as something else.
- **The first-week reveal shows the whole week**, runs where the calendar places them, not just
  lifts.
- **Meet names its provider.** Opened straight away because an AI app is already signed in, it says
  "Connected through Claude · change".
- **A stated split binds.** "Upper/lower" said at the start shapes the first week, chat and AI apps
  can change it later ("I'm moving to PPL"), and the plan check notes a week that drifts from it.

- **Low effort by default, depth where it pays.** Everyday reads, coaching chat and composition
  now run at low effort; the self-check passes, a week of meals and lab transcription at medium; health
  reviews, plan proposals and the case conference at high (no longer the highest setting). Measured
  first on all four CLIs and graded blind: low matched or beat medium and answered faster on each.
  Effort steps up on its own for a risky moment (fresh pain, a race two weeks out, a new nutrition
  finding) and for the one retry of a reply that missed its contract, and the run log now records the
  effort every job used. A setting you chose in Settings always wins.
- **Faster chat on Claude.** A turn that needs no tools starts Claude Code without its tool
  schemas, MCP servers, skills or a saved session: about 30K fewer prompt tokens a turn and a second
  or more off the start. A two-sentence reply streamed its first words in about 2.4 s.
- **Antigravity chat streams.** Replies on agy now appear as they are written instead of all at once
  when the run ends.

### Fixed

- **No agent runs before the welcome.** A fresh install no longer spends its AI on catch-up weekly
  passes (or a review per plan day) before the person has typed a word.
- **A race said in the first conversation becomes the running goal**, and onboarding never wipes a
  goal or run week already on record.
- **Day one reads honestly.** The Brief never calls recovery fine with nothing on record, a returning
  athlete hears "nothing recent to read" rather than "nothing yet", and a focus headline is a
  sentence ("Upper body today."), never a bare word.
- **The first week is not overnight news**, never lists a run-only day as a plan day, and "Remove this
  first week" now actually removes it.
- **Welcome addresses survive a reload** instead of being rewritten to Today, and Settings no longer
  waits on a slow AI-app login check.
- **The coach no longer tells you you're eating too little when you aren't.** It took a three-week
  average and set it beside a target that started that day. Now only Cairn's own fuel read can say you
  are under-eating; insights and the weekly read that claim it anyway are dropped, and chat is told the
  same rule.
- **"95% lean beef" is food, not a score.** A food's own percentage (lean, milk fat, dark chocolate,
  Greek yogurt) no longer trips the no-scores rule.
- **An Undo that can't run says so in plain words**, never an internal message.
- **Codex runs structured work again.** codex's schema flag is OpenAI strict mode, which refused
  every Cairn contract (HTTP 400) in about 3 s; the failure read as "rate limited" and held the
  provider. Each contract is now sent in its strict reading (every field named, optional ones
  nullable, the forced nulls removed from the answer), and one strict mode cannot express keeps the
  written contract. Verified live: 28 of 29 contracts accepted, and codex went from 0 to 11 of 12 on
  the everyday ops. A provider's refusal of a request is never read as throttling again.
- **A suggested session's items are closed to strength or cardio**, so a model can no longer label a
  drill "mobility" and lose the whole session.
- A CLI Cairn stopped itself (its timeout, a Stop) is no longer logged as out of memory.
- **Settings never waits on an AI app's version check either.** The installed-app and version reads
  answer from a PATH lookup and a background probe, and every agent pick peeks the login state
  instead of running a CLI on the server's event loop.
- Week-strip initials skip qualifiers ("LA", not "LA("); no benchmark praise with nothing measured;
  labelled plan fields; no stray scrollbar around the sign-in terminal.

### Internal

- **Releases are gated on the browser smoke**, and the perf budget is a blocking CI check: API rounds
  are now counted by dependency wave, identical run to run.
- **Load order can't crash boot.** Three import cycles that only worked in the usual load order are
  broken, and a test loads every cycle member first in a fresh process.
- **Every path under data/ resolves in one place** (`src/dataDir.ts`), so a bare test run never
  writes uploads, art, guides or a Garmin token into the real data folder either.
- **Tests are offline however they're run**: a bare `node --test` gets a throwaway database and no
  real AI CLIs. The enrich queue exposes an idle signal, so tests wait on it instead of sleeping.

## [2.1.4] — 2026-10-13

Fuel's today page leads with what you ate, the Brief cache keeps its own calendar, and a faster
test suite with the browser smoke now in CI. No migrations.

### Changed

- **Logged today comes first.** On Fuel's today page what you logged now sits right under the
  composer; this week's menu follows, folded to one line ("Today · 4 meals · ~2,410 kcal") that
  opens on a tap and remembers whether you left it open.

### Fixed

- **A saved Brief is no longer pruned on the day it is written.** Trimming the Brief cache to its
  three-week window measured from SQLite's UTC clock rather than Cairn's own local day, so the two
  could disagree about which reads were old.

### Internal

- **The test suite runs far faster.** Workers pull files from one shared queue, longest first
  (timed off the previous run), files that never touch the server code skip loading it, the
  installer suite is split six ways, and a few files no longer idle on open timers after their last
  test. Exact duplicate tests were removed.
- **CI runs the browser smoke** (every route and workflow in headless Chrome), so a broken smoke can
  no longer ship unnoticed.

## [2.1.3] — 2026-10-11

Train's "Where to focus" card says what its numbers count. No migrations.

### Fixed

- **One clock per headline.** "Week 6 of 6, 21 days to …" put the lifting block's week beside the
  race countdown with no label, so it read as the race's weeks. With a race in view the headline
  now leads with the countdown alone; otherwise it names "Lifting block week N of M". The block line
  under it names its clock too ("Sharpen · Lifting block week 6 of 6 — …"), and the race item no
  longer repeats the countdown.
- **The lever's next rung is the est. 1RM it sits at** ("Next rung: an est. 1RM of 120 lb is
  advanced for your 40s"), not "Target: about +25 lb on Barbell Overhead Press reaches advanced",
  which read as 25 lb more on the bar.
- **What moved says since when.** The date at the end of a row was the comparison point but read as
  the day it happened; it now reads "since Monday" / "since Sep 28", once, and a faster race
  estimate's arrow is announced as faster.
- **Held re-tests say when.** Inside a race's last four weeks the lift re-tests wait for race day;
  the window now reads as the week after it instead of "due now" beside "hold".
- **The health item reads as a sentence**: "Bring your lipids toward optimal", not "Move your
  lipids & cardiovascular".

## [2.1.2] — 2026-10-08

Units that follow you, your road on Horizon, and an app that opens faster: a lighter first load,
fewer reads before the first screen, and a Today that no longer shifts while it paints. Fields you
type in now stay above the iPhone keyboard. One migration (128) runs on boot.

### Added

- **Your road on Horizon.** Horizon → Week shows a trail from today to your furthest dated goal,
  with the milestones on the way; with nothing dated ahead it offers a starter instead. Its weight
  line is Today's own weight row.
- **Lab results in your own units.** Settings → Units → Lab results picks US or SI, or Automatic,
  which reads the system most of your last year of labs print in (a tie reads US). Every comparison
  runs in one unit per analyte, so a panel printed abroad trends with the ones from home; each value
  still keeps the lab's own print as reported. Findings, the coach's notes, the reaction model and
  symptom links all speak your system. Migration 128 adds `settings.lab_units`.
- **Units follow you from the first open.** A fresh install on default units adopts what the
  device's locale and time zone point at, once; body tape follows the weight unit. Units you set are
  never changed, and an install that already holds data keeps the ones it has been reading in.

### Changed

- **A lighter, faster first load.** Fuel, the calendar, body, journey and agent sign-in code load
  when first opened instead of up front, and their styles come with them: Today's JavaScript drops
  from 250 KB to 219 KB and its CSS from 68 KB to 58 KB, Horizon from 342 KB to 258 KB, Health from
  396 KB to 303 KB. About 10 KB of unused CSS is gone.
- **Fewer reads before the first screen.** The first-week status rides on the job list the app
  already reads, Horizon reads the season only when it shows it, and pictures are no longer
  re-requested after a service-worker update.
- **The rest bar steps aside while you type.** While a set field has focus the rest timer hides; it
  keeps counting and still tells you when rest is over, and returns when you leave the field.
- Byte budgets keep headroom over the measured size, so a small honest change no longer fails them.

### Fixed

- **Fields stay in view above the iPhone keyboard** across the app — set entry, chat, food notes,
  body measurements, settings and the welcome — with no random jumps and no more scroll than needed.
- Today no longer shifts down when the week strip paints, and releases the strip's space when it
  has nothing to show.
- The welcome re-reads first-week status once if the first job-list read fails.
- Body measurements keep the inches or centimetres a device chose over the Settings default.
- TSH and fasting insulin printed in mIU/mL compare as µIU/mL again.
- Sub-analytes (direct and indirect bilirubin, prealbumin, globulin fractions, mean cell
  hemoglobin) no longer borrow their parent's optimal band.
- Numbers in coach prose convert only when the analyte they belong to is certain; Lp(a) never
  converts.
- The installer says a published Railway template is published.

## [2.1.1] — 2026-10-08

The first visit after a one-click deploy now says where your access token is, and the installer
gets safer around project names, uninstall and your own settings. No new migrations.

### Added

- **A first visit says where your access token is.** Until anyone has signed in, the sign-in screen
  opens with a "First time here?" note: on Railway a button straight to the service's Variables tab,
  for the one-line installer the `.env` next to the install, otherwise `CAIRN_AUTH_TOKEN` in your
  server's settings, with the token box already open. The passkey offer after that first sign-in
  says why and points at Settings → Devices → Pair a device.
- **The Railway template is rebuildable from the repo.** `deploy/railway/template.json` declares it
  (image, volume, health check, port, auto updates, every variable with its description, the
  marketplace text), and `sh deploy/install.sh railway-template` builds it as a private draft in
  whichever Railway workspace you are signed in to: a scratch project from the spec, `railway
  templates create`, a check of the draft, and the scratch project deleted again, also on failure.
  `--publish` publishes a checked draft after a `[y/N]`. The two secrets are always Railway's
  per-deployer `${{secret(48)}}`; a draft that carries a fixed value is deleted, never published.
  Adding another host is documented in `deploy/README.md`.
- **A Railway install switches on automatic updates itself.** Railway's Image Auto Updates, in the
  Night window (02:00–06:00 UTC) the template uses. An existing setting is kept, and turning them
  off in Railway stays off on a re-run. `cairn.sh status` shows the setting. No more "turn this on
  by hand" step.
- **Railway installs and the template write `CAIRN_FEEDBACK_URL`**, visible and editable in the
  service's variables; set it to `off` to turn the feedback service off. `.env.example` now
  documents the 2.1 settings.

### Changed

- `--railway-workspace=` (now also `--workspace=`) accepts any workspace name, apostrophes included.
- Re-run hints in the installer repeat the options you ran it with, quoted so they paste.

### Fixed

- A Railway project name that is already taken now asks for a new name, offering the next free one
  (`cairn-2`), instead of stopping. With no terminal it says how to pass one.
- A deleted recorded Railway project no longer blocks a new name or carries its old image into the
  new project.
- The Railway installer no longer reuses or counts a project Railway is still deleting (`railway
  list` keeps one about 48 hours, with a `deletedAt`). Re-installing right after an uninstall now
  creates a new project instead of setting up in the one being deleted.
- A Railway `uninstall` (or `status`, `open`, `update`, `logs`) with a `--railway-project-name`
  other than the recorded one now refuses, instead of acting on the recorded project.
- `railway-template --publish` works in the same run that builds the draft, and links the template
  by the code Railway publishes it under.
- Re-running the Railway installer keeps a `CAIRN_FEEDBACK_URL` you set to `off` or emptied.

## [2.1.0] — 2026-10-08

Cairn 2.1 is the one you can run without being an engineer. One command, or one Railway button, puts
it on your own account, signed in, with pictures from the first screen. Upgrading from 2.0: back up,
pull, restart. Eight migrations (120–127) run on boot.

### Added

- **One-command install.** `curl -fsSL https://cairn.fit/install | sh` asks one question: Railway
  (about $5/month, nothing to keep running) or this computer (free, Docker or Podman, nightly
  updates that roll back on their own). It creates the project, volume, token and domain, deploys,
  and opens Cairn signed in. A `cairn.sh` next to it handles status, open, update, logs and
  uninstall. Guide: [`docs/HOSTING.md`](docs/HOSTING.md), every option in
  [`docs/INSTALL.md`](docs/INSTALL.md).
- **A "Deploy on Railway" button** (`https://cairn.fit/railway`) for people with no terminal,
  single-volume mode (`CAIRN_SINGLE_VOLUME`) so provider sign-ins survive a redeploy, and Railway's
  own image auto-updates.
- **Per-device sign-in.** A browser signs in once with a passkey, a one-time pairing code
  (**Settings → Devices → Pair a device**) or the token as recovery, then carries its own session.
  Each device can be signed out alone.
- **AI apps connect to `/mcp` on their own access**: a per-app key, or OAuth 2.1 with PKCE. Neither
  ever opens `/api`.
- **A welcome as the first run.** Hello, connect your AI subscription, then meet the coach, which
  streams your first week (the reply, fuel, then the week) and says when it is ready.
- **Pictures from the start.** A built-in pack of 211 exercise figures and 16 movement figures
  installs on first boot with no image key and no cost, and exercise guides import on their own.
  Image generation (now Nano Banana 2.1) stays an optional upgrade for anything the pack misses.
- **Units.** Weight shows in kg or lb, and distances in km or mi, everywhere prose names them.
- **An opt-in weekly usage ping.** It is off unless you turn it on.
- **Anonymous install counting, opt-out.** The installer sends two anonymous events to
  `cairn.fit` (the plan was accepted, then done or failed at a fixed step) so the project can see
  whether installs work. The plan says so; `--no-telemetry`, `DO_NOT_TRACK=1` or
  `CAIRN_NO_TELEMETRY=1` skips it. Every outbound connection is listed in
  [`docs/HOSTING.md`](docs/HOSTING.md#what-leaves-your-install).
- **Install and remove show their progress.** A provider card in **Settings → Agents** goes busy on
  the tap and says what the server is doing (checking disk, downloading, checking it starts), with
  the time so far; a failure stays on the card.

### Changed

- **AI providers use their own default model unless you pick one.** **Settings → Agents** has an
  Everyday and a Deep work model on each card: CLI default first, then the CLI's own model list
  (live where the CLI can list it, so it follows CLI updates), or any model id. Before, Claude was
  pinned to sonnet/fable, which a lower plan couldn't use; to keep that, choose them there.
  One migration (127). Effort per task is still set by Cairn.
- **Feedback reaches the project by default.** **Send feedback** now delivers to the project's
  feedback service (`https://feedback.cairn.fit`) instead of opening a GitHub issue. It still sends
  only when you press Send; your contact is kept for a reply and never published.
  `CAIRN_FEEDBACK_URL` points it elsewhere, and `CAIRN_FEEDBACK_URL=""` brings back the GitHub
  issue. Every compose file now passes the variable through.
- **One story across Today, Train and Horizon.** Horizon opens on a landing, each fact has one home,
  and every past or future day opens one day page.
- A done day is described by what the session was mostly made of.
- AI provider setup is honest about small hosted servers: a 0.5 GB trial volume fits one
  provider.

### Fixed

- **A CLI that refuses the model Cairn asks for no longer fails silently.** A refused model or
  effort is retried once on the CLI's own default, and remembered for six hours. Every failed
  attempt logs its exit code and a short redacted error tail, so "Agent process exited" is never the
  whole story.
- Impossible resting-HR readings no longer count as harm.
- The focused set field and the welcome composer stay above the iOS keyboard.
- Google sign-in for a provider works in print mode and starts on tap.

## [2.0.0] — 2026-10-04

Cairn 2.0 turns the read into a team. The Brief still opens your day; behind it, specialists now
act on the small things, explain every change, and let you put any of them back with one tap.
Upgrading from 1.x: back up, pull, restart. Six migrations (114–119) run on boot, and every v1
link redirects. See [`docs/OPERATIONS.md`](docs/OPERATIONS.md#upgrading-from-v1x-to-v200).

### Added

- **The team decides, you Undo.** Under the default lead mode, earned training targets,
  rotations and structure changes land on their own and announce themselves. Each one shows in one
  **Changes** feed with its why, an outcome phrase, a confidence word and a server-labelled Undo
  ("Restore previous Back Squat target"). Clinical, irreversible and goal changes still ask.
- **Five homes.** Today, Train, Horizon, Ask and You replace eight tabs. Every v1 `/app/<tab>/…`
  link redirects.
- **The six-stone cairn.** You opens on strength, endurance, fuel, recovery, body and heart, one word
  each. A stone opens to its evidence and its neighbours.
- **Horizon.** Week, race and season on one line of time, a race build drawn as terrain over the
  logged weeks, and goal, labs and scans on one timeline. Distances in km or mi.
- **Fuel and one food composer.** Chat and Fuel share one composer. A logged meal comes back as an
  editable card, with an observed intake band under the protein anchor. Ideas come from your own
  staples, one meal at a time.
- **Ask: what if.** "What if I move the long run to Saturday?" returns the ripple across the six
  stones. "Do it" hands it to the team as a draft and never applies it on its own.
- **Records and the doctor packet.** Records are grouped and searchable, with the lab flag apart
  from the optimal band. The packet builder has section toggles, a live preview, editable visit
  questions and "evidence wanted".
- **Every sport is a dose.** The whole training week is one read across every logged activity.
  Moved key runs keep their identity, and a recurring ride is the cross-training day.
- **Promo recorder.** `npm run promo` records the README clips, hero cut and trailer from the
  demo seed only.

### Changed

- **Atelier v2 design.** New tokens, self-hosted type (Young Serif, Hanken Grotesk, Martian Mono),
  a refreshed stone mark, a dark theme, and motion that respects reduced-motion.
- **Runs are read personally.** Runs are graded by your own HR model and your own words, never by
  Garmin's training effect or zones. "Long" means long against your own ordinary run.
- **The race build starts from what you've run.** Your best harm-free week of the last eight sets
  the floor, and the peak aims one step past it. A set-aside week is named on the plan.
- **A check-in tap eases the day; only objective evidence rests it.** A morning's harm read uses the
  watch's own wake-up readiness.
- **Meal plans draft on request.** Automatic weekly drafts are now an opt-in setting, off by default
  (migration 114).
- **A lighter Brief prompt.** Directives shed their storage identity and wearable metrics that
  never reported stay out of the prompt (each only at the prompt boundary; routes and MCP see
  everything), so the morning read ships ~114 KB instead of ~121 KB.
- **Faster opens.** Train, Health and Session each load with one request. Lazy bundles keep the
  eager shell under its 220 KB budget.

### Fixed

- Weight, blood pressure and other numbers typed in chat now land in their own tables. Same-day
  duplicate weight, tape and check-in rows merge, and a double-submitted weigh-in folds into one
  (migration 115).
- A meal you corrected by hand is never overwritten by a later re-read (migration 116).
- Doctor-loop follow-ups appear once, with their real due date.
- Installed PWAs update in place: the manifest identity is pinned, and iOS shows one optional note
  plus a "Copy token" in Settings.

## [1.9.1] — 2026-09-25

### Changed

- **Garmin shows real strength calories.** Sessions Cairn writes to Garmin carry an estimate
  from your sets, bodyweight and time (2024 Compendium METs) instead of Garmin's 66 kcal
  placeholder. Cairn's own energy math never counts it: Garmin's day is read back with that
  share removed (migration 113).
- **Smarter session cards.** A lagging muscle group gets one extra set, antagonist lifts pair
  as supersets, and every eased load lands on weights your equipment actually has.
- **Race-aware legs.** Taper, race week and the day before a key run lighten leg work instead
  of skipping it.
- **The plan respects what you did.** Loaded carries and holds, a weekly volume floor, and
  fresh prescriptions that stand until you've trained them.
- **Calmer brain.** Easy-run heart rate allows normal noise, check-ins count by day, a "Done"
  on a lab finding acknowledges it rather than clearing it, and only safety floors wait for
  your answer.

## [1.9.0] — 2026-09-23

### Changed

- **The coach pushes when the evidence says you can.** Your own stated week stops capping
  intensity, the extra-challenge set fires again, and earned lifts take their step.
- **The day you planned is the day you get.** A lift day you already trained this week never
  replaces one you haven't, and legs only just over their limit keep the leg day at held load.
- **One real leg session every week**, unless a genuine safety signal says otherwise.
- **Runs are decided on the morning.** A quality or long run reads your HRV, sleep, readiness,
  legs and your own words ("feel good, hills today"). A down week trims distance before intensity.
- **Protection reads your own normal.** HRV and resting heart rate judge your weekly average
  against your own band, and one missed sync never collapses the week.
- **Honest progress.** One slipping lift is not "worse", duplicate hand-logged runs count once,
  and a lift back from a break re-baselines instead of jumping.

### Changed — plan structure

- **Runs leave the strength plan.** Plan days hold lifts only. Runs live in Plan → Endurance and
  follow your stated run days; rest is simply a day you neither lift nor run. The coach stays fully
  hybrid. Migration 110 moves existing run items out, and history is kept.

### Fixed

- A morning run no longer turns the day's lifting session into a rest day.
- Race day is the race, with a proper half-marathon taper before it.
- The run engine's weekly km now matches the race ladder it shows.

## [1.8.1] — 2026-09-22

### Changed

- **Recovery is read against your own normal.** Muscle fatigue is judged against your own habitual
  load, so a hybrid athlete's regular running no longer reads as permanent leg fatigue. Lower days
  keep their squats and hinges, and legs can come due again.
- **A wearable reading only speaks for its own night.** HRV and resting heart rate hold a day back
  only when the reading is last night's; an older one is shown as context. Readiness counts only
  for its own date, and HRV is last night's value or nothing, never the weekly average.
- **One line for today's lift.** Brief, Session, the week strip and Train print the same line. A run
  on a lifting day reads "Run in · Pull still open", and a rest or easy suggestion rides as a caveat
  under the plan day, never as its title.
- **A coaching team.** Strength, endurance, nutrition, physio and an informational health seat each
  name the next step toward your milestones in a weekly Sunday review, reconciled by the priority
  order you set. It waits in the app and never notifies.
- **Milestones steer the plan.** Strength objectives appear on the road ahead with honest fit words
  (fits, stretch, beyond this block), never a percentage.
- **A cut keeps a real deficit.** Your food log is judged against the cut's own floor, a hold keeps
  the deficit instead of the calorie number, and carb ranges follow each day's training demand.
- **The race build holds its shape mid-week.** A harder-than-asked run closes an easy slot, down
  weeks win over a mileage spike, and training paces anchor on current fitness.

### Added

- **Movement considerations.** State a lasting, painless condition in onboarding or chat and plans
  stay balanced and whole, with optional condition-appropriate supportive work. It never gates a
  lift, and a physiotherapist can tailor it. Shown under Me → Life as "How you move".
- **14 supportive exercises** with form cues in the starter catalog for new installs.

### Fixed

- The day after a push session no longer suggests the other chest day over the programmed pull day.
- Tapping the Brief's "Next" line opens Plan on Training, not the last-used tab.
- Logging opens at today's target, never last time's numbers, and RIR starts blank.
- The Brief keeps its wording through meal logs and other saves, and opening Today never waits on
  an agent.
- A declined recovery week is not proposed again without a new safety reason.
- A lab finding only gates changes in its own area; it no longer blocks every team decision.
- Strength objectives resolve exercise names, so an objective named "Bench Press" finds its history.

### Upgrade notes

- Migrations v107–v109 run automatically on boot: a profile column for movement considerations, a
  strength-objective name repair, and clearing HRV values that held Garmin's weekly average. Back up
  first; migrations have no down path.

## [1.8.0] — 2026-09-01

### Added

- **Your strength sessions now show up on Garmin** — finish a session in Cairn and its exercises and
  sets are added to that day on Garmin Connect. When the watch recorded the workout too, the sets go
  onto that recording in place, so heart rate, duration and calories stay exactly as they are and the
  day never shows two activities; when you lifted with your phone alone, Cairn creates the strength
  activity for you. A day Garmin logged by itself is left alone, and if the watch's own recording
  turns up after Cairn already created one, the work moves onto the watch's and the placeholder goes
  away. A Garmin sync only looks back a week for sessions to send, so flipping the switch on does
  not dump a month of old workouts into Garmin. Runs, sleep and recovery still come in from Garmin
  exactly as before. On by default, with a switch in Settings → Sources → Garmin Connect.
- **You can send your whole training history to Garmin, once you've seen what it would do** — a
  sync only ever looks back a week, so older sessions stay put unless you ask. Asking shows you the
  list first: every finished session, oldest first, what would happen to it, and which lifts Garmin
  wouldn't recognise — with nothing sent. Say go and the sessions are sent in small batches, oldest
  first, so Garmin's calendar fills in the order you actually trained. You can also ask a coaching
  pass to tidy up the movements in that history first — both the ones Garmin's catalog couldn't
  place and the ones that were logged before Cairn started cleaning names up, which on a long-lived
  log is most of the messy ones.
- **Cairn speaks the watch's exercise vocabulary** — a lift is matched against Garmin's own exercise
  catalog (1527 movements) before anything is sent, so a bench press reads as a bench press on the
  watch rather than an unnamed set. The match is offline and needs no agent; the harder names are
  offered to a coaching agent as a shortlist to choose from, and a movement neither can place is
  quietly left out instead of guessed at. Logging a new movement from a session or from chat can
  spend a coaching pass to tidy the name so the catalog stays consistent.
- **A movement can be renamed to the name you'd actually write** — "db incline press" becomes
  "Incline Dumbbell Press" even after you've logged sets against it. Your numbers and history stay
  exactly where they are, and a rename across a real difference (barbell vs dumbbell, incline vs
  flat) is still refused.

### Fixed

- **Chat can read a pasted link without a headless CLI** — Antigravity's print mode auto-denies
  browse/shell tools it cannot prompt for, and exits with no answer. Cairn now fetches the page
  itself (the same pattern as listing a health-export folder so the agent never needs `ls`), drops
  the readable text into the prompt, and grants agy the scoped `read_url(*)` rule Google documents
  for headless fetching. A pasted study URL is also routed as current research, so a web-capable
  agent is preferred when one is actually available.

## [1.7.6] — 2026-08-31

The theme of this patch is a coach that believes the log. What you actually lifted, ran, and ate
outranks the calendar, a felt rating, and the plan's own bookkeeping. A week can hold a real rest
day. A worse lab panel is news. A goal you locked in chat stays locked — and when a write cannot
land, the reply says so.

### Added

- **The week can hold a real rest day** — a plan day can now be marked Rest: it takes its place in
  the weekly rotation like any other day, the morning read honors it as a suggestion (never a
  gate), and no drive setting or "yesterday went fine" streak can quietly turn it back into a
  training day. Training anyway on a rest day offers the next real session in your week, not a
  generic card.
- **The long run builds toward its target** — a template distance is now a destination, not a
  demand: each week's long run steps up from your actual longest recent run at a sustainable
  rate, holds on a week already carrying a full build, and the card says so in plain words.
- **The day adapts up, not only down** — on a morning your recovery backs and nothing is holding,
  the session carries one "Reach": a heavier single set on the main lift (or an all-out clean last
  set on an assisted or bodyweight lift), prefilled on the card. It only appears when it is actually
  on a card, and never on a lift that is being kept light.
- **Six anchor lifts in parallel** — strength objectives are now per-lift, so a squat, deadlift,
  bench, row, curl and press comeback can all be tracked at once; logging one lift closes its own
  objective and leaves the others open. The Progress strength card shows every lift you're
  rebuilding, one expanded and the rest a tap away.
- **A worse lab panel is an event** — when a re-measured marker comes back further off-optimal (or
  unchanged past its own recheck horizon), Cairn records the outcome on ingest, resurfaces the
  directive as a fresh card instead of silently editing the old one, lets a genuinely new result
  reopen an insight the 90-day dedupe had closed, and raises the checkup tile with the follow-up
  workups that finding warrants (ApoB, Lp(a), hs-CRP off a lipid flag). One whole-picture health
  review per upload batch instead of one per document.
- **The Brief looks back once, quietly** — one past-tense sentence about yesterday when there is
  something safe to say, silent otherwise.
- **You can inspect the coach's beliefs** — tap to set one aside. Causes you volunteered (travel,
  rough sleep, a work crunch) are remembered and tested quietly against outcomes, never as a
  diagnosis.
- **Usual meals draft in Chat** — focusing the composer offers up to three usual meals as drafts
  to edit and send, so the estimate is of what you actually ate. The Today one-tap re-log strip
  is gone; capture lives in Chat, where voice and check-in already live.
- **A chat promise leaves a trace** — "I'll flag that to your coach" now records a real proposal
  for you to confirm (never auto-applied), and the reply only claims the hand-off when it landed.
- **Chat can log how you feel** — tell it "I feel great" or "that session was rough" and it records
  the same check-in the app does, energy/sleep/soreness/mood on the usual 1–5 scale.
- **Session logging paints before it waits on the network** — an added exercise, a logged set's
  chip and progress, and a skip all show up instantly, then reconcile with the server; a set
  logged offline stays visibly queued and replays once you're back.
- **The rest timer survives a locked phone** — it's now a real deadline instead of a counter that
  freezes when the screen sleeps, so returning to an overdue rest completes it correctly, and once
  the countdown ends the bar counts up ("Rested 4:10") until your next set.
- **An optional screen wake lock while you train** — turn it on in Settings → While you train to
  keep the screen awake for the length of a session.
- **Navigation that answers the Back button** — the plan's Changes record joined the Plan bar,
  and drilling into a marker domain on Stand is a real page: the browser Back button returns to
  the overview instead of leaving. Settings puts you first and folds the operator console under
  the hood.

### Changed

- **Work at your real working weight counts, even on a day the plan called light** — a rest day you
  chose to train through, or a travel day you still hit your numbers on, no longer gets quietly
  written off as unusable evidence; only illness or a real pain flag still holds it back.
- **Capped work is the strength signal** — you do not need to log a felt rating for a set at the
  top of the range to count; a plan that has not moved is not automatically a plateau.
- **Progression asks for more when you have earned it** — under a "push me" drive, completing every
  set at the top of the range steps the load (and variety and new lifts are no longer held while
  fueling settles); a plan that sat under your real working weight is re-grounded with the step,
  not a catch-up hold. Safety floors (pain, soreness, a fresh brake, a cut) are unchanged.
- **A soft "ease off the calories a bit" no longer blocks a lift you've clearly earned** — losing
  weight faster than planned no longer stops a load increase either, though the single heaviest set
  of the day still gets parked until things settle. Only an actual stall or slide in your lifts still
  holds the load where it is.
- **At the goal, the answer is food — not less training** — within reach of a lose-mode goal (or
  at it), an underfueling read no longer shrinks the plan: earned steps and holds keep their full
  sets and load (only the near-maximal single parks), and the fuel read's corrective is the bounded
  step toward maintenance. The standing "move fuel toward maintenance" question no longer re-drafts
  itself nightly, and it now surfaces on Today even in lead mode.
- **A recovery week is earned by the log, not the calendar** — Cairn no longer suggests a reset
  because N weeks have passed or because two sessions felt flat; it looks for a real shortfall in
  what you lifted plus a drift in your physiology after a run of genuinely loaded weeks. Travel-light
  weeks no longer count as loaded weeks. **"No" means no** — a declined recovery week stays declined
  for the rest of the block unless a genuinely new safety-grade signal reopens it.
- **Harm now includes the body's response** — a day counts as "went fine" only when the log AND
  your physiology agree: a hard cardio day, your longest run in ninety days, or a next morning
  that answers badly (rest-grade readiness, low HRV status, clearly elevated resting HR) all stop
  the app from softening the next day's read upward.
- **A rest-grade readiness reading is rest** — a fresh reading at or below the deep band gets its
  own rest read in its own words; adaptation may ease it to easy movement, never into a session.
- **The app stops stacking runs** — after a hard run or a new-longest run, the next day's easy
  read never opens as another run: leg-driven cardio is held (an easy walk stands in) while the
  strength half of the day is untouched.
- **A string of hard days is a note, not an automatic rest** — several loading days in a row now
  shows up as a caveat on today's session rather than forcing a day off by itself; a rest still comes
  when something about today itself actually backs it. At the far end of a hard stretch with nothing
  else wrong, the day eases instead of training through it or resting outright.
- **A completed log outranks a felt rating, lift by lift** — a low "how did that feel" score is
  set aside when the actual sets logged say otherwise, and a later strong session can clear an
  earlier low one before its week is up. Rating energy or sleep as "okay" (a 3) is tracked like any
  other check-in — it no longer reads the same as not checking in at all.
- **Pain decides one movement, not the day** — three bands, one question: did it settle by the next
  time that movement loaded.
- **The training block follows your stated priorities** — a race you marked as supporting work no
  longer turns the block into an aerobic base; strength or muscle leads until the race is close.
- **Fewer questions you already answered** — chat checks your usual training hour and the log
  before asking; a stale draft is refreshed against current evidence instead of becoming a
  question nobody could answer. A Garmin strength merge and a routine meal-plan refresh land
  quietly with one-tap Undo. A dismissal informs the next read only after it repeats on distinct
  days, never from one tap.
- **A blood-draw morning is sequenced onto one place instead of two** — a same-day lab draw or
  duplicate export upload now folds into a single record automatically, instead of showing up as
  two separate entries with the same readings.
- **Health imports keep working when a coaching assistant is unavailable** — Cairn now recognizes
  when a connected AI provider is out of quota or needs sign-in and reads lab results straight from
  the export instead of stalling, and Settings explains the wait ("Limit reached · resets …")
  instead of just showing "Connected."
- **Your measured resting-metabolism number now adjusts for weight change since the test** — a scan
  taken at a different bodyweight no longer overstates or understates today's baseline.

### Fixed

- **A goal you locked in chat stays locked** — a short confirmation after you named the number no
  longer silently drops the write; if it cannot save, the reply says so instead of claiming it
  locked.
- **A quality session is never the long run** — interval work does not steal the long-run slot,
  whatever the GPS distance.
- **Session-suggest copy stays in its card** — streaming "why" prose no longer spills as raw text
  under Today while the loading card vanishes.
- **A training day you chose to train through was being mislabeled as recovery on every lift** — a
  rest day taken by choice was quietly marking a month of real work as unusable evidence; the last
  60 days of your training record have been repaired.
- **A session card no longer says the same thing twice** — a lift already carrying a sentence about
  why it's holding no longer also gets a "reduced" note stacked directly above it, and your own note
  on a card is never cut off to make room for the server's line.
- **A missing minus sign on an assisted lift no longer flips it to weighted work** — a positive
  weight typed onto a lift you do with assistance is stored as assist again, the plan target follows,
  and rows already flipped are repaired.
- **Evenings no longer date things to tomorrow** — a fuel change that landed at dinner could be
  re-suggested the same night, an evening Garmin merge could lose its Undo on refresh, and a swap you
  had already trained through could be announced again; all now read the local day.
- **Switching your session no longer gets stuck** — picking a different day's workout after a
  synced run that happened to match your plan could lock you out of changing your mind; a
  synced cardio activity now stays on its own record and never locks the session it doesn't belong
  to.
- **A pain rating no longer shows up as a lab result** — office-visit vitals like a pain score are
  recognized as vitals, not treated as an analyte.

### Notes

- Schema migrations **93** through **99** run automatically on boot (dismissals and beliefs as
  inspectable evidence, assisted-sign repair, a mismatched auto endurance-base block is abandoned,
  60 days of mislabeled recovery outcomes are repaired, one active strength objective per lift, and
  rest as a first-class plan day). Back up before deploying, as always.
- Upgraders: finished strength sessions now sync back to Garmin by default once your Garmin
  credentials are configured. Settings → Sources & automation turns it off.
- Service worker cache v550 → v564; installed PWAs self-update on next open.

## [1.7.5] — 2026-08-24

A small patch finishing what 1.7.4's look-ahead started: the calendar can now hold *today*, not
just tomorrow — and a lab draw knows which half of the day it owns.

### Added

- **The Brief reads today's calendar, not just tomorrow's** — an appointment you've explicitly
  marked as taking the day now reads as the rest you asked for on that very day, instead of only
  being honored one day out. A plain errand or trip still just compresses the window; your word
  is what makes a day yours.
- **A blood-draw morning is sequenced, not just softened** — a lab draw on today's calendar
  leans the day easy *and says the draw comes first*: movement belongs after the needle, because
  exercise beforehand can nudge the very numbers being measured. A rest earned by your own
  signals — a short night, a run-down check-in, a low reading — always keeps its own reasons.

### Fixed

- **A progression sentence stopped contradicting itself** — one rotating phrasing of the
  push-earned load step mentioned "every set" on a day whose whole point was that not every set
  had to cap; it now says what it means.

## [1.7.4] — 2026-08-23

A patch about grain and horizon: progress is judged lift by lift instead of writing off a whole
day, and the Brief reads tomorrow's calendar before spending today. Art generation now heals
itself, and every exercise can carry an optional how-to guide.

### Added

- **An optional how-to layer behind every exercise** — a pulled-in step-by-step guide, primary
  and secondary muscles, equipment and two demonstration photos, tucked behind a quiet "How to"
  row in the exercise detail view. Nothing is fetched until you ask for it from Settings, and a
  movement it can't confidently match asks you a single yes/no instead of guessing.
- **The Brief looks one day ahead** — a trip, event, or appointment on the calendar for tomorrow
  can now gently re-time an already-planned rest day into an easy session, so today doesn't lose
  ground to a rest that was only ever going to move by a day anyway. A rest called for your own
  safety is never touched by this.

### Changed

- **Progress is judged lift by lift, not day by day** — a confounder on one exercise (a skipped
  accessory, a shared training day) no longer keeps every other lift that day from counting
  toward progression. A day pushed at your own request can now earn real progress under a "push"
  training preference, while every safety check still applies exactly as before.
- **A day you opened on purpose stays open** — returning to the app no longer silently drops you
  back on yesterday's Brief after you deliberately looked at a different day.
- **A session's adjustments are explained once, calmly** — instead of repeating the same
  explanation on every affected exercise, an adapted session now says why just once, in a
  quieter tone.

### Fixed

- **Art generation recovers on its own** — a failing image model now backs off and retries
  automatically instead of needing a restart, and Settings shows a calm status line when
  something needs attention.
- **Art model and cost overrides reach the container** — the optional `GEMINI_IMAGE_MODEL` /
  `ART_*` settings documented in `.env.example` are now forwarded by `docker-compose.yml`;
  previously a value set in `.env` silently never reached a Docker install.

## [1.7.3] — 2026-08-17

The theme of this patch is a coach whose evidence discipline matches its confidence. Under lead
mode it now gives you a heads-up with a one-tap undo instead of asking permission for changes it
can safely own — and in exchange it holds itself to a harder standard of proof: a protective
calorie raise can never outrun measured maintenance, a half-logged day is treated as absent
rather than "low", a queued change is re-checked against the evidence in force on the morning it
applies, and a target you set yourself outranks anything the machine had queued.

### Added

- **The coach gives a heads-up instead of asking** — under lead mode, goal-date and structural
  plan changes are announced with a one-tap undo instead of parking behind a question
  (VISION Amendment 3). Clinical findings, locked exercises, and irreversible changes still ask.
  A change that misses the week's change budget is delayed to the next natural boundary, not
  dropped.
- **The cut is grounded in the log** — the calorie target during a cut derives from a safe
  pace band (0.5–0.75% of bodyweight per week) and a bounded deficit against maintenance
  measured from your own logged reality. When the numbers say the date, the *date* moves —
  the calories stop inflating to defend an optimistic deadline.
- **Your own number outranks the queue** — you can set your calorie target directly
  (`POST /api/nutrition/target`, MCP `set_nutrition_target`); any queued machine adjustment is
  set aside with a receipt saying exactly that.
- **The coach asks for the measurement it's missing** — when a decision is steering on a stale
  weigh-in or waist measurement, a quiet request appears: one card at a time, a few asks, then
  it lets go instead of nagging.
- **The week ahead answers instantly** — the week-ahead read is served from a cache warmed in
  the background, never composed inline while you wait.

### Changed

- **Protection buys maintenance, never a surplus** — a protective fuel raise (heavy endurance
  load during a cut) is capped at measured maintenance, and only when maintenance really is
  measured from complete logged days; a formula estimate can hold the target but never raise it.
- **An unlogged day is not a small one** — logged intake counts as evidence only when the day
  reads complete: a morning-to-evening span carrying real calories, or a whole day declared at
  once. A partial or missing day is absent, never "low" — so thin logging can no longer read as
  under-eating, and "you're behind on fuel" nudges are withheld when the log can't support them.
  The system recognizes your logging mode — full, occasional, or quiet — and adjusts what it
  treats as evidence accordingly.
- **A pending change is judged against the day it applies** — a queued nutrition change is
  re-derived at its boundary before applying; if the evidence in force that morning no longer
  supports the number, it is trimmed or set aside with a receipt instead of applied on faith.
- **The brake needs a second opinion** — a single watch-state dimension no longer holds back a
  training day by itself, and an HRV dip registers on a meaningful band of your baseline rather
  than a bare sign flip. Safety vetoes are untouched.
- **A goal date is not renegotiated weekly** — the goal date adapts only when the projection is
  materially past it (two weeks or more) and never twice inside a cooldown window.

### Fixed

- **A parked change is not a reading** — a change parked by the change budget stays parked until
  its turn instead of being quietly reclassified and observed away.
- **Draft proposals with future evidence dates no longer jam adoption** — provenance dates are
  clamped at write time, quarantined per row at read time, and a repair migration heals existing
  poisoned drafts.
- **An outranked measurement request keeps its place** — a higher-priority ask no longer resets
  the patience ladder of the requests waiting behind it.

### Notes

- Schema migration 92 runs automatically on boot (repairs draft rows carrying future evidence
  dates). Back up before deploying, as always.
- No changes under `public/`; installed PWAs need no update and the service worker version is
  unchanged.
- Bundled agent CLI pins bumped: Claude Code 2.1.233, Codex 0.147.0; the Grok installer checksum
  re-pinned.

## [1.7.2] — 2026-08-06

The theme of this patch is a coach that runs on *your* numbers. Heart-rate zones now come from your
own logged runs instead of a population formula, a race goal becomes a steady pull that only green
weeks follow, the strength block's phase enters the progression math, and the training week is read
as the repeating ring it actually is — so the planner stops creating the collisions its own reader
then flags. Around that core, another round of honesty: a day is judged against the calorie bar that
was in force that day, an explanation buys time instead of permanent silence, and a correction never
eats a receipt.

### Added

- **Your zones, from your runs** — a personal heart-rate model is derived nightly from your logged
  runs (field test, then sustained-effort estimate, then a ceiling fallback), and every surface that
  speaks a zone resolves through it, with the population formula only as a last resort. A
  calibration ladder tracks when your threshold, easy pace, and lift estimates were last anchored to
  real evidence — and quietly suggests a test only when a stale number is steering a live decision.
- **The race pulls** — a race goal becomes a constrained trajectory whose pull rides the top of the
  safe band on green weeks only, yields during strength peak weeks, and the countdown anchors to the
  plan week (a finished race goes quiet the next morning).
- **The block's phase enters the math** — accumulation banks rep saturation at half-pace steps,
  intensification lets a strong top set earn the step, and a realization week prescribes a genuine
  heavy single whose logged result anchors the calibration ladder.
- **A hard day earns its fuel** — each day is classified light/standard/big from the run intentions
  and heavy-lower days; a big day earns one quiet carb-bias line (today only, never retrospective),
  and the weekly meal plan is drafted against the week's demand map.
- **The week reads its own shape** — the layout read flags a recovery day sitting adjacent to the
  long or quality run and three-hard-days-in-a-row stacks, and hands the evolution prompt a verified
  suggested move. The quality-slot placement ladder searches the whole ring — no layout places
  quality work on a leg day when a legal alternative exists.
- **Easy runs are held to your own easy** — the last fourteen days of runs are read through your
  personal bands; hard work everywhere with easy work nowhere becomes a gentle caution quoting your
  own ceiling in bpm — counsel, never a gate. An insufficient or implausible model stays silent.
- **The blank page gets a week** — a brand-new plan offers "Shape my first week": an agentic
  first-week composer running through the same propose→apply autonomy gate as everything else, with
  an optional one-line instruction ("I can only train 3 days…") carried end to end.
- **Chat can write a run** — one run per turn, through the same writer the weekly tick uses,
  merge-not-replace, personal-model zone tags, refusals over guesses — and every readback is
  composed from a re-read of the store, never from the model's memory.
- **A combined stress budget** — the run planner reads the strength-sourced share of leg fatigue
  decayed forward to the long-run day, and the two engines stop spiking the same week.
- **Sign-in fits the screen** — the agent-login terminal spawns at the browser's fitted size instead
  of a fixed 80×24 that folded OAuth screens out of view, and any sign-in URL the CLI prints
  surfaces as tap-friendly Open / Copy buttons.

### Changed

- **A regression during underfueling holds** — instead of cutting load, it holds with the fueling
  story; repeated deloads escalate into a rep-scheme wave with a settle bound. Movement risk demotes
  pain-flagged swaps, and Epley noise on a thin estimate can no longer earn a deload by itself.
- **The week is a ring** — collision detection, hard-stack scanning, clearing-slot legality and
  day-after checks all read Mon–Sun as cyclic (a Fri→Mon stretch is one stack), so week-boundary
  collisions stop hiding.
- **The anchor reads the closed week** — weekly run volume anchors to the previous full Mon–Sun week
  on both halves of the calculation, so a week's prescription can no longer grow from the runs it
  itself prescribed.
- **A day is judged against the bar in force that day** — the underfueling read reconstructs the
  accepted calorie target per day from its history instead of applying today's bar to the whole
  window, weights days by energy, and ignores a fat-fingered outlier bar that would otherwise own
  the verdict.
- **An explanation buys time, not silence** — a strength-regression explanation whose remedy was
  delivered and given a fair test window becomes dated history instead of suppressing the case
  conference forever; a live symptom never expires.
- **A plan vouches for the week it judges** — compliance learned that a prescription too stale to
  vouch for the week behaves as absent, and the weekly auto-apply tick leads only after you have
  explicitly handed the run week over.

### Fixed

- **Today is the local calendar day everywhere** — every remaining UTC-framed date site now frames
  through your local day, so evaluation windows and evidence dates stop drifting a day forward every
  evening.
- **A correction never eats a receipt** — a chat correction is judged against the original reply it
  corrects, and a refused or failed revert whose prose claimed success is replaced by an honest
  correction; change receipts survive both.
- **A question is never a veto** — asking "will you revert this?" is read as the question it is, in
  every gate, instead of being executed.

### Notes

- Two new tables (`hr_model_state`, `calibration_events`) created on boot; no migration required.
  Schema version is unchanged.
- Service worker cache v543 → v548; installed PWAs self-update on next open.

## [1.7.1] — 2026-08-04

The theme of this patch is accountability in both directions. The brain already knew how to lower
your training volume to protect recovery or fuelling; now every set it takes away is owed back, said
out loud, and returned when the reason passes — and everything it is still holding for your decision
has a place where you can actually see it. Underneath, the signals it reasons from got another round
of honesty: a lab marker's age is judged by what kind of marker it is, a stale readiness number
behaves as absent, and a calorie target arrives with its arithmetic instead of as a bare number.

### Added

- **A cut set is owed back** — when the brain reduces an exercise's sets (to protect fuelling, for
  example), it now steps down at most one set at a time, announces the change instead of applying it
  quietly, and records a debt: once fuelling settles and the day reads "proceed", it proposes the
  climb back, one step per week boundary. Editing the exercise yourself clears the debt — your hand
  always wins.
- **"Waiting on you"** — decisions the coaching brain is holding for your call no longer age off the
  bottom of the Changes feed. A new block beside the plan's forward note (plus an API endpoint and
  MCP tool) lists everything still waiting, each in the plain sentence the case conference wrote for
  you — and it stays until you resolve it.
- **A calorie target shows its work** — when a nutrition target moves, the note now carries the
  arithmetic behind it: your logged intake over the last three weeks, your weight trend over the same
  window, and the maintenance those two imply. Thin logging gets an honest "confidence is lower"
  line, never blame.
- **Plan rewrites explain themselves per movement** — a full program restructure now records what
  each exercise looked like before and after, so the Changes screen can say exactly what moved
  instead of only that "the plan changed".
- **A marker's age is judged by its kind** — genetic results never go stale, slow-moving markers
  keep their standing for months, fast-moving ones are doubted sooner. Lab findings re-derive daily
  so a directive is always built from readings that are still current.
- **Push drive answers with the work that's due** — a stacked-days rest suggestion now comes with
  the targeted work that has genuinely accumulated, not a blanket day off (from the preceding
  rounds, first released here).
- **The Apple Health Shortcut ships signed in the repo** — install works with zero configuration.

### Fixed

- A stale training-readiness reading can no longer steer today's decision — it behaves as absent,
  like every other wearable signal, and the rolling-average back door is closed.
- The learning ledger can reach conclusions again: predictions survive recomputes, verdicts land on
  the decision that owns the metric, and trust adjustments stay within the same signal source.
- Interpretation stops outrunning its evidence — what the model is told and what you read both stay
  inside what was actually observed, and cautions are built only from readings that are still
  current.
- A rest-day session keeps its movements, and the last of the old pain mini-forms is gone — pain is
  reported in your own words.
- Two wearable-absence phrasings could collapse into the same sentence on the same morning; the
  "nights" voice now has its own words.

## [1.7.0] — 2026-07-30

Several connected rounds land here, and they share one direction: the coaching brain got harder to
fool and easier to trust. It can now tell a day you have genuinely earned from a day it simply knows
nothing about — so a morning read can offer room to reach instead of only asking you to hold back —
and it checks its own advice afterwards, quietly walking a change back when what it predicted did
not happen. Underneath that, the signals it reads got more honest: a wearable number that stopped
syncing now behaves as absent rather than as this morning's truth, muscle recovery fades over hours
instead of flipping at midnight, and a rest suggestion you have repeatedly trained through without
harm softens instead of repeating itself. Training also gained your own ordering of what it is all
for, endurance that knows the difference between a road ride and a trail climb, and a pain note you
can actually close. Food estimates now say how sure they are, and a meal logged in chat fills in with
the review it promised.

### Added

- **Your priorities, in your order** — you can now say what training is actually for, ranked
  (longevity, muscle, leanness, strength, endurance), what role endurance plays alongside it, and a
  duration you want to be capable of. The coaching picture follows that order instead of assuming a
  mixed profile means every goal weighs the same. Left unset, nothing about your existing setup
  changes. Cairn also reads your logged work to describe a capability as ready, building, rebuilding,
  or not yet observed — a description, never a change to your plan.
- **Endurance that knows the terrain** — trail and lift-served mountain biking, road, gravel, alpine
  and Nordic skiing, touring and the rest are now distinct rather than one "cycling" or "skiing"
  bucket. A road ride no longer counts as evidence you are ready for a two-hour trail day, and load
  accounting reflects climbing, technical descending, and the trunk and grip demand each mode
  actually asks for.
- **A running week that moves with your life** — the run plan is now a set of weekly intentions
  reconciled with what you did: an actual run closes the matching easy, quality, or long intention
  whichever day you ran it, key runs are spread rather than stacked onto one opening, and work that
  no longer has a clean opening simply stays undated. Nothing is called missed, and nothing turns
  into catch-up mileage.
- **Rest days come with somewhere to put the energy** — a rest or easy Brief now offers two or three
  low-key options (an easy spin, a walk, mobility, core) drawn from what you have actually been
  loading and steered clear of anything currently sore, so a quiet day does not read as a void. Still
  a suggestion; still nothing you owe anyone.
- **Pain and injury you can actually close** — the finished-session note became a lifecycle. Report
  it, get asked about only the movements it genuinely touches, and resolve it in one tap from the
  Life card, the panel (now reachable on a rest day too) or chat — and resolving it truly quiets the
  Brief, the banner and the timeline instead of leaving an echo behind. A recurrence starts a fresh
  chapter without erasing the history. Soreness and performance read as words now, never numbers.
- **A day you have earned reads like one** — when your own logged evidence backs it (recent sessions
  coming back strong, nothing fresh pulling the other way), the morning read offers room to reach
  inside the session rather than a flat "train". A watch alone can never grant this, and it never
  makes the session longer — it is permission to push, not extra volume.
- **A week you have earned can build a little faster** — a run of aligned outcomes with nothing
  missed and no training symptom on record now earns a slightly larger next step on a lift, and a
  slightly bigger running week, each inside a declared ceiling. Safety floors never move, one good
  week straight after a bad one cannot whipsaw you upward, and mileage is held to the stricter
  standard because tendon and bone adapt on a slower clock than a good fortnight can prove.
- **The brain checks its own advice — and walks it back when it was wrong** — a change to your
  training now predicts something checkable and only when you are already logging what could
  disprove it: that sessions do not start feeling worse, that joint pain does not get more frequent
  than it already was, that a lift holds its strength, that a bigger running week does not cost your
  overnight recovery. If one of those genuinely misses, the change is drafted back to where it was
  through the same review and one-tap-undo path as anything else. A missed workout never triggers
  this — that is your call, and undoing your plan over it would be punishment.
- **Home base, and travel that stays temporary** — set your home location once, by hand. A dated trip
  becomes the coaching location while it is active and reverts on its own afterwards, while upcoming
  and past trips stay on the timeline without ever overwriting home. No weather provider, no browser
  location request, no daily "where are you" prompt — context only.
- **A logged meal fills in with its own review** — chat's "I'll fill in the nutrition details"
  finally resolves visibly, inside the same message: the ingredients the estimate was built from,
  each with its own amount, and a plain line saying how the numbers were obtained. No follow-up
  message, no notification, and a later revision updates the review in place rather than adding a
  second one.

### Changed

- **A reading that stopped syncing stops speaking** — every wearable number now carries how old it is
  allowed to be before it can speak for today (a night's sleep two days, readiness one, heart-rate
  variability and resting heart rate and load three, fitness markers a fortnight). Past that it
  behaves exactly as absent — never a stale vote at a discount. A wearable trend whose newest point
  is weeks old likewise reports no direction and no projection, and says when it was actually last
  measured.
- **Muscle recovery fades instead of flipping at midnight** — recently trained muscle used to be a
  yes/no with a hard cliff, so four sets and thirty sets were the same thing and both went from
  smoked to fresh overnight. It is now a dose that decays at each muscle group's own rate; a
  110-minute run is no longer the same event as a 55-minute one; and a running week finally counts as
  work in the weekly balance read. Everything that asks "is this still recovering" now asks one
  question, which is why the Brief no longer says quads and calves are due the morning after the long
  run that flattened them.
- **Soreness brakes only what you trained** — a rough session used to slow your whole body for three
  days. It now scopes to the muscle groups that session actually worked, and stays conservative when
  it cannot tell which those were.
- **Rest stops repeating itself when you keep training through it** — if several recent rest mornings
  were trained through with nothing in your feedback suggesting it cost you, the next one softens a
  notch to easy rather than repeating a suggestion you have already answered. Anything clinical is an
  absolute floor and is never softened, and a rest morning you honor resets the pattern.
- **Estimates say how sure they are** — a vague guess no longer counts the same as a photo read: a
  low-confidence food entry stays visible but is excluded from the food-quality tallies and from lab
  correlation evidence, because an uncertain estimate is not evidence either way. A meal plan more
  than three weeks past its week now reads as aged even when nothing upstream changed, and an active
  lab finding on saturated fat or added sugar now lands a plain, non-blocking note on a plan that
  reads "watch" on that band.
- **The mood you log is part of the picture** — a check-in's mood has been recorded since the very
  first check-in and read by nothing. It now appears in the evidence behind a read as context,
  deliberately without steering the read itself: a passing low mood should not be able to turn an
  otherwise evidence-free morning into a conclusion about your recovery.
- **Rotating a movement in starts from a real number** — a swapped or added movement is now grounded
  server-side: your supplied target if you gave one, then that lift's own logged history, then a
  conservative starting idea from a related lift (advisory only, never saved, and retired by your
  first logged set), then the baseline cue. A plan target that had fallen behind your actual lifting
  catches up through the ordinary progression path.
- **Training cards say one thing once** — a session's easing is stated once instead of three times in
  competing voices, the fuel guard keeps its training consequence without printing calorie mechanics
  onto a lift card, and progression phrasing rotates by day and by movement so the same sentence does
  not greet you for a fortnight.
- **A quieter morning** — logging a burst of sets on a day whose read is already settled no longer
  sets off a chain of coaching recomputes, while a late correction still re-opens the day for an
  honest re-read.
- **More reliable coaching responses on one more assistant** — structured-output enforcement now
  covers an additional connected coaching CLI, so plan changes, meal plans and swaps come back in the
  expected shape rather than narrated around.
- **The repo reads like the project it is** — the README is roughly half its former length with one
  quickstart instead of two, live counts instead of a year-old drifted number, and the MCP server
  promoted from a footnote to its own section. Executed one-round build plans are out of `docs/` (git
  history keeps them), the vision document's plan of record caught up with what actually shipped and
  records two honest reversals, and the design and quickstart docs name tabs that exist.
- **Dependencies current** — a high-severity path-traversal advisory in the HTTP-server dependency
  chain is cleared, along with a URI host-confusion issue; the audit now reports zero known
  vulnerabilities.

### Fixed

- **A watch worn only in the daytime reported a resting heart rate that was not one** — readings in
  the 94–118 range taken off a daytime low, which then fed a daily false "resting heart rate
  elevated" caution. That value is now accepted only when the watch genuinely witnessed rest, "no
  data" sentinel values are rejected at the door, and the affected history is repaired.
- **A rough session could prolong its own verdict** — the low-performance signal read your last few
  sessions, so a rest suggestion made sessions rarer and the evidence that would clear the flag took
  longer to arrive. It now reads a plain seven-day window, a later good session clears an earlier
  flag, an opened-and-abandoned session counts as nothing, and each flag dates to the session that
  caused it rather than to "now".
- **The brain's self-checking almost never reached a conclusion** — two changes whose questions
  overlapped cancelled each other out, and with several questions opening a week the ledger had
  reached exactly two conclusions in its entire life against 82 left hanging. The most recent change
  now owns the measure, so the question that is actually live gets a real answer.
- **The learned adjustments could freeze on old evidence** — the model read the oldest verdicts
  rather than the newest once the history grew, a learned step for one lift could be shadowed by an
  unrelated note, a safeguard against repeatedly reversed decisions quietly stopped firing on the
  busiest area (exactly the one it exists for), and an adjustment earned once applied at full
  strength forever. Learned adjustments now fade with age and stop moving numbers after a year.
- **A meal correction in chat reached nothing** — "add half the Brussels sprouts from the appetizer
  list" minutes after logging lunch was answered as though it had been recorded, while nothing
  changed and no estimate was made. Menu wording now counts as food, a follow-up amendment lands on
  the meal you just logged instead of creating a duplicate, the assistant is barred from claiming it
  logged something when it did not, and the fuel strip no longer disagrees with the reply beside it.
- **A restart no longer costs a day of learning** — the nightly pass was the last job still gated on
  the server being awake at exactly 3am, with its last-run date held only in memory. A deploy through
  that hour silently threw away the whole day's reconciliation, evaluation and model rebuilds; it now
  catches up like every other daily job.
- **Escaped punctuation in a morning headline** — a read that stored an ampersand as its escape code
  ("Push session `&amp;` run complete") printed the code itself. Prose is decoded on the way in now,
  refused if it still arrives escaped, and the stored history is repaired.
- **Plan notes that had fossilized** — coaching adjustment notes layered on top of each other until
  old fragments were stranded mid-sentence, and one internal-sounding line ("Explicit plan-day
  override: Day 2.") reached the athlete. Notes keep one replaceable layer, truncate at a sentence
  boundary, and the existing damage is repaired.
- **A completed long effort closes the long run** — a quality-bearing long session now closes the
  matching intention instead of leaving duplicate long work open, and a completed cardio date is
  reserved rather than offered again.
- **Movement checks only appear when they mean something** — the check now renders only for a
  movement with a genuinely relevant, live pain note, and an imported legacy note can no longer
  masquerade as a live prompt.
- **A calorie target is no longer eased for a plan you did not eat** — when the weight did not move
  as expected, the target was the only explanation available, so it got adjusted even on a week the
  plan was never followed. How closely the plan was actually eaten is read first now, and an unclear
  week ends the question honestly rather than convicting a target that was fine.
- **A check-in is no longer judged against the trend it was made to change** — the weight slope
  behind a nutrition check-in now starts at the check-in, waits for enough weigh-ins to say anything,
  and stays quiet until then.

### Notes

- This round includes schema migrations **80** through **87**. Two add optional profile fields
  (ordered training priorities, home location); the rest change no schema and repair or compact data:
  fossilized plan notes, implausible historical watch readings and "no data" sentinels, escaped
  day-read prose, a large pile of historical resolved-directive rows, and overlapping prediction
  windows. All are idempotent. Down-migrations remain unsupported — back up before deploying.
- PWA cache `cairn-v538`.
- Learned adjustments, predictions and their verdicts remain internal instrumentation: they ground
  future tuning in what actually happened, and none of it is ever shown to you as a score.

## [1.6.0] — 2026-07-25

Three connected rounds land here. The day read grew more self-consistent and more honest about what
it actually knows — the Brief and the full coaching picture can no longer disagree, a single short
night no longer reads as a stacking trend, and a chronically short sleeper is offered their due
session instead of being told outright to rest. The coaching brain also gained a way to check
whether its own advice was followed, a few small honesty passes landed in athlete-facing text, and
responses from a connected coaching assistant are now more reliably shaped. Food logging also got
more honest about time and richer under the hood: a meal now remembers when you actually ate it,
not just when you typed it, and chat, a written note, and a photo all capture a meal the same
complete way.

### Added

- **Today picks one true lead** — the main column now arbitrates a single lead among the Brief,
  feedback, an insight, the weekly read, or fuel instead of stacking competing cards; a quiet day
  with nothing new lets another surface take the position.
- **The coaching brain checks itself** — each morning's read now carries a plain, checkable
  prediction (did you rest when it suggested rest, train when it suggested training), settled the
  very next day. This is internal instrumentation that grounds future tuning in what actually
  happened — never a score, and nothing about it is shown to you directly.
- **More reliable coaching responses** — when the connected coaching assistant supports it, plan
  changes, program evolution, the week-ahead preview, and meal plans/swaps are now structurally
  enforced to match the expected shape, so a malformed or narrated-around response can no longer
  slip through unnoticed.
- **Log a meal for when you actually ate it** — mention "a late dinner last night" or "lunch
  yesterday" in chat and it's recorded against the day and time you meant, not the moment you typed
  it. An unstated time is left exactly that — unstated, never guessed at or shown as midnight — and
  you can move an entry to the right day or fix its time afterward the same way you'd fix a macro.
- **Meals captured more consistently everywhere** — chat, a written note, and a plate photo now
  read a meal the same way: broken into its parts with a quantity for each, plus a coarse read on
  things like sodium, added sugar, and food quality that can later be weighed against your labs.
  Every estimate now records how it was obtained, so a stated amount and a rough guess are never
  presented as the same kind of number.

### Fixed

- **The Brief and the coach can't quietly disagree anymore** — a gap where the Brief's own read
  could build a thinner picture than the full coaching context let the Brief say "train" on a day
  the fuller picture had already called for rest.
- **One night isn't a trend** — a single short night no longer reads as "stacking up," and a
  several-day-old readiness reading no longer forces a recommendation as if it just came in this
  morning.
- **Chronic short sleep gets an easier read** — instead of being told outright to rest, a
  persistently short sleeper is now offered their due session with a caveat, and only a fresh short
  night backed by a genuinely short rolling average forces rest.
- **Lists read the way a person says them** — "your left knee, right shoulder, and lower back"
  instead of a run-on comma splice, across joint-pain notes, plan-selection reasoning, and other
  athlete-facing text.
- **A real closing line when you finish a session** — varied phrasing consistent with the rest of
  the Brief's voice, instead of one fixed client-side message.
- **The meal-plan assistant sees your coaching focus** — it was already being handed the day's
  coaching focus but wasn't rendering it into the prompt.
- **Factual percentages are no longer flagged as scores** — "you're at 80% of your protein target"
  now reads through; a bare or invented percentage still doesn't.
- **The day-read history no longer double-counts a revisited day** — a day whose read legitimately
  evolved (rest in the morning, trained anyway) had been recorded as several duplicate rows, skewing
  any date-by-date look at that history.
- Corrected an invalid default AI model name that was silently breaking image-similarity matching.

### Notes

- This round includes schema migrations **78** and **79**. Migration 78 deduplicates historical
  day-read ledger rows and hardens the guard that prevents the duplication from recurring. Migration
  79 adds an optional, additive "eaten at" time to logged meals. Down-migrations remain unsupported.

## [1.5.1] — 2026-07-24

Progress now opens into Fuel → Intake: a calm, gap-honest 35-day read of
Energy, Protein, Carbs, Fat, and Fiber. It keeps historical and current target
provenance visible, excludes open days, and pairs sampled clearly estimated
food quality and saturated-versus-unsaturated fat context with preparation,
cooking-oil, and culinary-memory context. Today and the day-fuel view gain the
same richer picture without making Food a primary navigation destination.

### Added

- **Progress Intake analysis** — a 35-day, gap-honest Energy/Protein/Carbs/Fat/
  Fiber view with target provenance and open-day exclusion.
- **Food-quality context** — clearly estimated, sampled quality and fat-balance
  reads that account for preparation, cooking oils, and remembered culinary
  context.
- **Fuel across surfaces** — expanded Today and day-fuel detail, with matching
  REST and MCP availability for the nutrition progress data.

### Fixed

- **More resilient nutrition refreshes** — privacy, error, and enrichment
  handling stay bounded when nutrition data is incomplete or a refresh fails.

### Notes

- Intake and food-quality reads are estimates; older categorical history may
  not support the same detail. No schema migration is required.

## [1.5.0] — 2026-07-23

Cairn's learning brain became more reactive and legible: fuel truth, lab and
felt-signal feedback, freshness, coach reads, learned models, and daily
composition stages moved forward together. Chat gained adaptive lane routing
with per-run model/reasoning bindings and local-frame weekly reads; Today now
focuses attention on meaningful actions, and timed training sets have a
stopwatch.

### Added

- **Durable daily sessions** — accepting a suggested or chosen session now creates
  a full, versioned snapshot that survives reloads and keeps custom work distinct
  from weekly-plan templates. The Today flow restores that session, preserves its
  prescription, and explains when a different replacement is no longer safe after
  meaningful work has started.

## [1.4.0] — 2026-07-19

Cairn can now keep medical imaging with the written findings that give it
meaning. Bring in JPEG, PNG, PDF, or MyChart findings and organize them by
body region and marker; import DICOM Part-10 files or ZIP archives into a
durable, recoverable study library. The viewer is deliberately non-diagnostic:
it helps you navigate supported classic monochrome images, while the written
report remains authoritative. PWA cache `cairn-v510`.

### Added

- **Imaging alongside findings** — JPEG, PNG, PDF, and MyChart findings can be
  associated with clinically organized body-region and marker groups.
- **Durable DICOM import** — direct Part-10 and ZIP import with resumable jobs,
  recovery after interruption, Study/Series/Instance indexing, and safeguards
  against UID and patient-identity conflicts.
- **A bounded, non-diagnostic viewer** — supported classic monochrome studies
  offer window/level, frame, and instance navigation; unsupported objects say
  clearly why they cannot be shown.
- **Careful image assistance** — AI use is limited to representative PNGs, and
  any image observations remain explicitly unconfirmed; written reports are
  the clinical authority.
- **Privacy-first imaging controls** — authentication and no-store responses,
  privacy-redacted public and export surfaces, crash-safe deletion/quarantine,
  and read-only MCP imaging tools. Raw imaging files are PHI.

### Notes

- Imaging schema updates run automatically on boot. The current migration is
  **v67** (`dicom-private-identity-hardening`); down-migrations remain
  unsupported.

## [1.3.0] — 2026-07-17

Endurance becomes a first-class citizen alongside the barbell: runs and hikes
shape recovery, rest, fueling, and the week, and the coaching brain learns how
the athlete responds to mileage the same way it learns lifts. Training identity
got sharper — one lift is one row everywhere — and the daily surfaces read
faster: a muscle-first Train tab, a week-in-review that reads in seconds, and a
workout moment with a pre-session primer. PWA cache `cairn-v506`.

### Added

- **Endurance, first-class** — runs and hikes participate in recovery, rest-day
  logic, fueling guidance, and the week view; a hybrid week sequences the
  runner and the lifter so the two don't compete on the same day.
- **The brain learns endurance** — run-volume expectations in the decision
  ledger, VO2max and easy-pace response patterns, and a hold/ease-only learned
  run-volume step.
- **Cut-quality read** — whether a cut is preserving muscle: weight trending
  down while strength holds, read calmly from Energy Balance.
- **Exercise identity** — one lift, one row, everywhere: plural and possessive
  variants fold into a single identity, with one-tap merge suggestions for
  near-duplicates and a curated lift read replacing the uncapped scroll.
- **Support-work intelligence** — a lagging lift proposes building its weak
  link, not just more of itself.
- **The workout moment** — a pre-session primer, felt freshness, and
  finish-moment feedback folded into the done card.
- **Week-in-review and the road ahead** — a latest-state, grouped weekly card
  that reads in seconds, plus one dated forward timeline of what's coming.
- **Next checkup** — the doctor loop surfaced: ordered future labs and
  follow-through tracked to completion.
- **The team's week** — a digest of the coaching brain's specialist voices with
  visible evaluations.

### Changed

- **Train leads with muscle groups** — the journey story folds beneath a
  muscle-first overview.
- **The weekly read persists compactly** — acknowledging it is not dismissing
  it; the read stays quietly available.
- **A resumed PWA checks for updates actively** — an installed client catches
  up on next open instead of sitting stale.
- **A sturdier brain under the hood** — metabolic control loop, autonomy
  atomicity, and scheduler durability; meal quality and constraint freshness
  enforced on nutrition writes.

### Fixed

- **iOS agent-login paste** — a native paste box under the login terminal; iOS
  never offers its paste menu on xterm's hidden textarea, so OAuth codes were
  impossible to enter from a phone.
- **"Hold this" sticks** — holds persist and review holds retire on every
  terminal transition; routine progressions no longer consume the surprise
  budget, and budget holds wait quietly instead of interrupting Today.
- **Chat verifies plan writes before confirming** — no confident confirmations
  over failed writes; newly created sessions finish reliably.
- **Cross-domain marker asks dedupe** — the same lab request no longer arrives
  from two domains at once.

### Notes

- Migration **v66** (`exercise-key-plural-fold`) singularizes exercise-key
  tokens so plural variants fold into one identity; down-migrations remain
  unsupported.

## [1.2.0] — 2026-07-14

Cairn's daily loop is calmer and more trustworthy: the Brief explains the
signals behind its read, recovery and training load use personal baselines, and
nutrition changes carry through to the plan instead of stopping at advice.
Capture is more durable offline, Garmin strength imports reconcile safely, and
Apple Health gains secure, revocable, least-privilege Shortcut pairing
groundwork. PWA cache `cairn-v492`.

### Added

- **A clearer daily read** — the Brief leads with the win, names the few signals
  that shaped the day, and frames gaps as calm context rather than a verdict.
- **Personal recovery and load context** — wearable recovery and training-load
  bands learn the athlete's own baseline, with sparse-data fallbacks that stay
  useful without pretending to know more than the history supports.
- **Nutrition follow-through** — accepted energy-target changes can refresh the
  downstream meal plan through the existing autonomy and undo ledger; Energy
  Balance now leads with plain-language direction and visible confidence.
- **Apple Health pairing groundwork** — an authenticated owner can create a
  short-lived, single-use pairing code, exchange it for a hashed, revocable
  token scoped only to daily-metric ingestion, and manage connections through
  REST and Settings. Pairing management is intentionally owner-only REST, not
  an MCP capability.

### Changed

- **Background coaching follows local time** — scheduling, freshness, seed
  dates, and draft-adoption grace windows use the configured local day while
  retaining UTC timestamps for durable ordering.
- **Adaptation survives interrupted stewardship** — eligible orphaned drafts
  can re-enter the server-owned autonomy path after a bounded grace period,
  preserving vetoes, natural boundaries, and Undo.
- **Energy estimates are more robust** — expenditure reads weigh the whole
  available picture, degrade honestly when inputs are thin, and avoid letting
  one anomalous signal dominate a recommendation.

### Fixed

- **Offline logs are recoverable** — failed outbox rows can be retried or
  removed, so a stale “Needs attention” toast no longer remains over the app.
- **Garmin strength imports are atomic** — detected sets reconcile as one
  transaction, respect hand-entered work, and cannot leave partial sessions
  behind when an import fails.
- **Small-screen polish and determinism** — wrapped pills no longer clip, tape
  inputs prefill from the latest measurement, and local-date tests no longer
  flake around midnight UTC.

### Notes

- Migration **v65** adds nullable source-agnostic daily-metric fields for total
  calories, distance, exercise minutes, stand hours, SpO2, and VO2max. Fresh
  Apple Health pairing/connection tables are created idempotently with
  `CREATE TABLE IF NOT EXISTS`; down-migrations remain unsupported.
- Cairn does **not** ship a validated Apple Shortcut artifact by default. Guided
  iPhone installation remains opt-in and unvalidated until an operator
  configures a trusted Shortcut URL; the documented manual-builder path remains
  the fallback.

## [1.1.1] — 2026-07-12

Cairn can now support a household safely by running one isolated released
instance per person on the same private Docker host. Each member gets their own
database, uploads, tokens, connector secrets, provider login home, tools, and
Tailscale HTTPS origin; Cairn remains intentionally single-user per process.
No schema migration is required. PWA cache `cairn-v473`.

### Added

- **Household deployment guide** — a production-oriented Compose/Tailscale path
  for adding partners or family members without sharing clinical data or credentials.
- **Clean personal bootstrap** — `CAIRN_BLANK_PROFILE=1` seeds only a neutral
  exercise catalog, with no example plan, measurements, or training history.
- **Explicit onboarding sex** — first-run setup captures the value used for
  sex-specific health ranges instead of silently defaulting a blank profile to male.

### Changed

- **Reusable release Compose** — container name, loopback bind, and host port are
  configurable while existing single-instance defaults remain unchanged.
- **Reliable release updates** — in-app and public instructions refresh the
  release Compose file before pulling, because tagged release assets pin exact images.
- **Release security parity** — fail-closed auth and Settings-secret encryption
  variables now pass through the published Compose file.

## [1.1.0] — 2026-07-11

Cairn's background expert team becomes more trustworthy and less chore-like. Intelligence outputs
are now accepted by meaning, not merely by valid JSON; failed providers repair, rotate, and fall
back calmly. Plan and Meals show the current plan, upcoming changes, and recent changes instead of
making Drafts the normal workflow. The Docker image is leaner, with coaching providers installed on
demand into a persistent tools volume. No schema migration is required. PWA cache `cairn-v472`.

### Added

- **Visible future adaptation** — Plan, Meals, and Today surface scheduled changes before they land,
  with Hold, Why, and Undo near the change rather than a separate Drafts inbox.
- **On-demand coaching CLI installation** — install only the provider you use from Settings; pinned
  identities/checksums and a persistent `cairn-tools` volume keep upgrades reproducible.

### Changed

- **Semantic intelligence contracts** — each operation validates the shape and meaning it needs,
  attempts one bounded repair, then rotates to another provider before using deterministic or stale
  fallback content.
- **Food intent stays clean** — ordinary food events no longer become durable meal preferences that
  distort later planning.
- **Autonomy language is consistent** — public docs and program-evolution prompts now match the
  server-owned policy: bounded reversible changes can land at natural boundaries, structural changes
  announce first, and clinical or goal-identity decisions always ask.

### Fixed

- **Stop remains Stop** — cancellation now propagates through verification and week-ahead fallback,
  preventing canceled work from being persisted later.
- **Calm degradation** — invalid agent responses no longer create empty drafts or misleading Today
  reads, and failure telemetry retains the rejected contract for diagnosis.

## [0.8.0] — 2026-07-04

The body surfaces get an **elite figure**: the crude ellipse packs are replaced by one
authored anatomical drawing (male/female from a shared skeleton) shared across Train and
Stand. PWA cache `cairn-v427`.

### Added

- **Elite body figures** — a vendored, dependency-free `public/cairn-body-figure.js`
  (`window.CairnBodyFigure`) replaces the crude ellipse packs with one authored
  anatomical drawing (male/female from a shared skeleton). It powers **Train ›
  Muscle balance** (front/back muscle map with band tone overlays and a due-only
  pulse; tap a muscle to jump to its row) and the **Stand › Where you stand** figure
  — a fixed reference silhouette whose tappable measurement callouts read each site
  against a reference physique scaled to your height (waist ≤ half height, shoulder
  ≈ 1.4–1.6× reference waist, arm ≈ calf, weight from FFMI), with a selected-site
  detail panel and an under/reference/over read. Both surfaces degrade gracefully to
  the prior figures if the library is absent. PWA cache `cairn-v427`.

## [0.7.0] — 2026-06-27

Cairn's coaching brain now has a **conductor**: one sequenced, whole-athlete focus that
arbitrates training, running, DEXA, labs, nutrition and recovery instead of flooding the
app and prompts with competing cards. This release also adds the deterministic running
engine, richer DEXA and muscle-group reads, stronger HealthOS validation, in-app update
detection, and the first data-triggered plan-evolution cadence. Migrations **v44-v47** run
automatically on boot. PWA cache `cairn-v166`.

### Added

- **Whole-athlete coaching focus** — new `GET /api/coaching-focus` + MCP
  `get_coaching_focus` return one lead lever, 1-2 parallel levers, explicit deferrals,
  cross-domain connections, and one batched re-test checkpoint. The same read is rendered
  first in plan prompts and surfaced as the lead card/thread in the PWA.
- **Running brain** — new run zones, weekly periodized run plan, run variety read,
  endurance re-test prompts, and a draft-only apply path:
  `GET /api/run-plan`, `/run-zones`, `POST /api/program/run-plan/apply`, plus MCP
  mirrors. Prescriptions carry real bpm zone bands and structured intervals.
- **DEXA targeting** — DEXA regional data now drives concrete training/nutrition targets
  with a plain "path to your next scan"; low BMD and visceral-fat signals stay
  clinician-framed and informational.
- **Muscle-group trajectory + test week** — per-canonical-group advancing/stalling reads,
  plateau variation menus, and a cadenced strength test-week invitation with benchmark
  lifts to re-test.
- **HealthOS hardening** — blood-pressure capture/read, symptom-to-marker connections,
  transient-marker handling, numeric plausibility clamps, non-clinical marker filtering,
  and conventional clinical marker ordering for the app and doctor report.
- **Training-intelligence standing** — Progress now benchmarks strength capacity against
  sex/age standards, reads VO2max for age, flags imbalances, names the lever, and folds
  DEXA/endurance re-tests into the performance read.
- **Garmin richness** — daily and activity sync populate more runner metrics, stress,
  body-battery-style fields where the device provides them, race predictions, training
  load balance, HR extremes, and richer activity detail.
- **Self-hosted update detection** — Settings → Data now shows the running Cairn version,
  latest release status, a What's-new link, and copy-paste update commands. The Docker
  image bakes `CAIRN_VERSION` from the release tag.
- **Data-triggered plan evolution** — the scheduler can draft an early plan evolution
  when logged data materially shifts (stalled lift, under-trained weak point, test week
  due), with cooldown/signature dedupe so it drafts once per real shift.

### Changed

- **Me opens to Standing** — the review-first Me surface now leads with "Where to focus",
  then the where-you-stand health read. Health is the lab-data home with Read / Markers /
  Records / Share / Learned; the old Brain view is folded into Health → Read.
- **Progress and Endurance are quieter** — conductor-led views keep the main action visible
  and collapse deeper benchmark detail behind a single "The full read" disclosure.
- **Today speaks with fewer competing banners** — the conductor thread subsumes the old
  health lever/goal-line pile when it has a trustworthy lead.
- **Doctor-facing marker review is easier to scan** — clinical panels now follow a
  conventional lab-review order, electrolyte ordering is explicit, and doctor export
  actions stay reachable.
- **Release workflow** — the tag-driven image workflow now bakes the exact tag into the
  image so update checks report the running version correctly.

### Fixed

- Run-plan proposals now persist structured interval prescriptions through the normal
  plan apply path without touching strength work.
- Plateau variation menus render real exercise names instead of leaking `[object Object]`.
- Urine dipstick markers group as urinalysis instead of being mis-filed under serum
  glucose/bilirubin/blood-cell groups.
- Eyeglass-prescription fields extracted from eye documents no longer show up as lab
  markers.
- The standalone health/performance lever is suppressed when the conductor already owns
  the focus, so the same advice does not repeat in three places.

### Notes

- Schema migrations **v44-v47** are additive and run automatically. Back up before
  deploying schema changes; down-migrations are not supported.

## [0.6.1] — 2026-06-24

Maintenance release for the early clinician/export follow-up after 0.6.0.

### Changed

- Improved the Health panel information architecture and clinician report readability.
- Clinically ordered health markers and kept report export actions sticky.

## [0.6.0] — 2026-06-24

The biggest release since the open-source launch: Cairn stops feeling like a set of tabs you
operate and becomes **one invisible coach that speaks through Today**. It reads your whole day,
knows who you are, follows your own device's clock, evolves your training plan over time, and
connects every lab finding to the meals and the training it should change. A run of schema
migrations (**v38–v43**) and dozens of new surfaces — all holding the constitution: calm, no
scores, pull-never-push, you-drive, nothing auto-applies. No manual upgrade step; migrations run
on boot. PWA cache `cairn-v140`.

### Added

**The unified coach — Today as one voice**
- **Honest "done" day-read** — a day you genuinely trained reads *TRAINED TODAY*, never "EASY DAY";
  the agent voices it as a fact it can't downgrade.
- **Post-session debrief** — after you train, the Brief reads you back: today's top set, the next
  session, a real protein gap — woven into a warm read-back, not a form.
- **Day-ahead forward line** — a quiet "↗ Next: …" under the Brief shows tomorrow's focus and muscle
  groups, attached on every read (survives caching), so the Program tab is never required reading.
- **One coach voice on the Today rail** — a single "✦ Also worth a look" masthead and one shared card
  frame (accent spine + radius), so the arbitrated cards read as one continued voice, not loose features.
- **The adjustments digest reads like a coach** — leads with earned overloads and frames missing-pattern
  gaps gently ("add a little core", never "no X programmed").

**Goal beyond weight loss (migration v41)**
- **Goal modes — lose / maintain / gain** — the goal is first-class: a maintaining athlete anchors to
  real TDEE (no forced deficit), a building athlete gets a conservative lean surplus, and the
  getting-lean/deficit framing is conditioned out of every plan / meal / chat prompt so you're never
  pushed into a cut you didn't ask for. Lose/Maintain/Gain selector in Me → Profile.
- **Daily fuel review + edit** — a calm "today's fuel" glance on Today taps through to an editable day
  review in Plan → Meals (correct a macro, rename, fix a meal slot). Capture stays in Chat; the review
  is never a logging form.

**Era 2 — the calm daily driver**
- **The Today salience arbiter** — one deterministic ranking pass over the whole Today surface: the
  Brief is always the hero, the top couple of cards render inline, the rest collapse behind one quiet
  "N more". An empty-data card self-omits — a quiet day is just the Brief. (The fuel card surfaces only
  when there's food to *evaluate*, so Today never nudges you to log.)
- **Reachable cited evidence** — a curated, offline trusted-guidelines pack (AHA/ACC, Endocrine Society,
  KDIGO…) keyed to the connected-brain markers, so the brain can cite its directives with no web access.
  `GET /api/guidelines` + MCP `get_guidelines`.
- **Photo → macros** — a plate photo in Chat creates an instant food note, then a vision agent estimates
  editable, confidence-banded macros that upgrade it in place. Degrades cleanly with no vision agent.
- **"Since you last looked"** — one calm line for the single most notable change (a merged lab, a resolved
  directive, a PR, an applied plan) since you last opened Today. Never a streak or counter; silent on a
  first open.
- **Gentle "is this still your goal?"** — a rare (~90-day), dismissible check-in card; confirm or change
  restarts the clock, and a new user is never nagged.
- **The learned timeline** — a pull-only Me → Health → Learned read that projects your load-bearing
  memories, outcome learnings, and connected-brain directives. Explains, never grades.
  `GET /api/learned-timeline` + MCP mirror.

**A device-following clock (migrations v42 / v43)**
- **Time-of-day-aware coaching** — Cairn's whole clock now follows your *device* instead of the
  server/UTC, via an IANA zone the PWA sends and the chat worker re-establishes. An evening log lands on
  the right day at home *and* while traveling, and the agentic brain knows whether it's your morning or
  your night ("RIGHT NOW: …" in the prompts). Logs stay UTC instants — only the framing moves.

**The knows-me coach**
- **Grounded, personalized "knows-me" coaching** — responses are grounded in who you actually are
  (memory, about-me, history), so the coach reads less like a generic model and more like someone who's
  been coaching you for months.

**Elite strength planning (migration v40)**
- **Exercise canonicalization** — a 13-group canonical muscle taxonomy that adds first-class core /
  forearms / mobility, deterministic classification, duplicate-movement dedup, and per-group weekly-set
  bands (plain words, never a score).
- **Auto-progression engine** — reads your last logged top set + RIR and proposes the next session's
  target (overload / hold / deload / vary — conservatively clamped, injury-aware), surfaced on Today's
  lift card with "apply to my plan".
- **The logged-lifts → plan loop closes** — program state (per-lift trend, plateau/stall, volume
  landmarks, mesocycle) feeds the coach; a "what changed & why" digest surfaces on Today and Progress →
  Program.

**Adaptive program intelligence (migration v38)**
- **The plan evolves** — a deterministic program-state engine under an agentic plan-evolution loop that
  progresses what's working, deloads/rotates what's stalled, and periodizes toward an active mesocycle
  block, plus a movement-variation library for plateau breaks. Drafted through propose → apply, never
  auto-applied. `POST /api/program/evolve` + MCP mirror.
- **Intensity-aware Brief** — only genuinely-loading days count toward earned rest; a recovery day breaks
  the streak; off-plan sessions get content-true titles; the Lately feed expands strength rows to their
  movement breakdown.

**The connected brain goes deeper**
- **Whole-picture synthesis** — a prioritization layer collapses the directive flood into a handful of
  tiered, connected priorities, and an agentic pass writes the whole-picture story (the headline, the 2–3
  priorities and how they connect, the single highest-leverage move). `GET /api/health/focus`,
  `GET /api/health/synthesis` + MCP mirrors.
- **Marker canonicalization** — different labs name the same analyte differently ("Vitamin D" /
  "25-OH Vitamin D"), splitting one series in two; a deterministic KB plus an agentic reconciler now merge
  them (never conflating clinically-distinct measures), so every connected-brain surface aligns
  automatically.
- **Stale acute-marker decay** — an aging hs-CRP/ESR-class finding drops out of the daily "honor these"
  block to an informational "recheck" note instead of capping training every morning (chronic markers like
  ApoB never decay).

**Doctor-ready export (migration v39)**
- **Clinical report** — a self-contained, print-to-PDF clinical document: findings to discuss, markers
  grouped into panels with the latest value + lab flag + optimal target + full dated history, a DEXA
  section, supplements, and a "Copy for MyChart" plain-text twin. Stamped with your name (`profile.name`,
  migration v39). `GET /api/health-report(.txt)` + MCP `get_health_report`, surfaced as "Export for my
  doctor".

**Distribution & onboarding**
- **Secure self-host phone path** — `scripts/setup-phone.sh` auto-detects your private `https://…ts.net`
  URL via Tailscale Serve; a fail-closed `CAIRN_REQUIRE_AUTH` boot guard refuses to start an exposed
  instance without a token; a one-click "Open in GitHub Codespaces" front door; a "Phone & PWA access"
  Settings card.
- **Offline seed-art pack** — pre-baked studio illustrations ship in the repo so a fresh seed and the demo
  render real photos with no Gemini key (`npm run seed:art:build` to rebuild).

### Changed
- **Today is agenda-driven** — the rail is produced by the salience arbiter, reusing the rich existing
  cards and falling back to the fixed rail if the route is absent. Plus interactive progress charts,
  cardio-prose labels, and an "add to home screen" install coach.
- **Generated reference indexes regenerated** for the new surfaces: `docs/API.md` (**195 routes**) and
  `docs/MCP-TOOLS.md` (**162 tools**).

### Fixed
- **Auto-progression "apply to my plan" now applies** — the change carries `day_number`/reps/reason (the
  missing `day_number` was the "No plan day NaN" / "Couldn't apply" failure) and dedups drafts per day.
- A planned **run is skippable** on Today exactly like a lift ("not today"); a synced run overrides a stale
  skip.
- `latestSleep`'s 30-day HRV baseline dedups to one row per date, so two wearables feeding the same nights
  no longer double-weight the recovery norm.

### Notes
- The schema spans migrations **v38–v43**; they run automatically on boot. Back up before deploying schema
  changes — down-migrations are not supported (see `docs/OPERATIONS.md`).

## [0.5.1] — 2026-06-18

**Pasted lab panels now capture every marker.** A comprehensive panel (e.g. a Function Health export
with 100+ markers) was being analyzed down to ~40 — the analyzer dropped the "boring" in-range long
tail. This release makes health-record analysis complete and faithful: it transcribes the whole
panel, prefers the strongest model, and self-corrects a short read. No schema change — a drop-in upgrade.

### Fixed
- **Every marker is captured now.** A 100+ marker paste was curated down to the "decision-useful" ~40
  — the full CBC differential, electrolytes, the entire urinalysis, the omega/fatty-acid
  sub-fractions, and the sex/thyroid hormone panel were silently dropped. The analyzer now
  transcribes the complete panel verbatim, in-range markers included. (Re-analyzing a real Function
  Health paste went from **44 → 128** markers.)
- A silent **100-marker cap** that would clip a comprehensive panel even on a perfect read — raised
  to 250, comfortably clearing any real-world panel.

### Changed
- **Health-record analysis now prefers the best model.** Lab / DEXA ingestion runs **Claude-first**
  (then Codex), instead of the load-spreading round-robin rotation — faithful transcription matters
  more than spreading load for a one-off panel. An explicit per-task `health` agent route still wins.
- The extraction prompt now demands a complete, verbatim transcription — no curation, every
  in-range/normal marker included, the long-tail categories named explicitly — plus a self-reported
  marker count per panel. (It previously said "prefer real, decision-useful markers", which was the
  curation bug.) The same "no curation" guidance was added to the chat `log_health` path.

### Added
- **Self-correcting completeness check.** For a pasted-text panel, Cairn estimates how many results
  the source lists and, if the extraction comes back grossly short, re-runs the analysis once
  (Claude-first, with an explicit "you missed many" nudge) and keeps whichever read captured more.

## [0.5.0] — 2026-06-18

**Connect a coaching CLI without touching a terminal.** This release makes the agent layer
first-class and honest: sign in from inside the app, see which CLIs are connected and what model each
runs, and trust that only working agents are used. No schema change — a drop-in upgrade.

### Added
- **In-app agent login** — open **Settings → Agents → Connect** and a real terminal opens right in
  the browser to walk you through that CLI's sign-in (Claude Code / Codex / Antigravity / Grok). The
  server runs the login as itself, so the credential lands where the agent reads it — no
  `docker exec`, no `-u app` to remember. A PTY bridge over a WebSocket, with no native build step.
- **Honest rotation** — an installed-but-not-logged-in CLI is automatically kept **out** of the
  coaching rotation, so a half-configured host degrades cleanly instead of failing requests. Each
  card shows a clear **✓ Connected / Connect → / Installed / Not installed** state.
- **Version & current-model visibility** — every agent card shows the installed CLI version and the
  model it's currently using (read for free where the CLI exposes it; codex from its config).
  Transparency only — defaults are kept, nothing is pinned. `GET /api/agents/:name/info` + `/models`
  (+ MCP `get_agent_info` / `list_agent_models`)
- **Reorganized Settings** — a calm segmented sub-nav (**Agents / Sources / Automation / Data**) that
  never drops an unsaved edit when you switch sections.

### Changed
- The **agent-health card speaks plain words** ("reliable" / "mostly clean" / "often retries")
  instead of a percentage — no numeric scores, per the constitution.
- A pinned per-task agent now goes through the same retry + circuit-breaker + telemetry path as the
  auto rotation.
- Docs lead with in-app **Connect** as the easy path (`docker exec` as the fallback); the generated
  API/MCP reference and `SECURITY.md` cover the new surface. PWA cache `cairn-v89`.

### Fixed
- Grok now shows **✓ Connected** after an in-app device-auth login (it was stuck on "Installed").
- The login modal keeps a failed or interrupted login readable (Close + **Try again**) instead of
  vanishing after a second, traps focus, and fits small phone screens.
- The Settings save bar no longer false-flags "Unsaved changes" on a fresh load.
- The Settings sub-nav highlights the selected section correctly; off-plan exercise cards persist
  after the first logged set.

### Security
- The in-app login bridge is gated by the same `CAIRN_AUTH_TOKEN` and optional per-IP rate limit as
  the rest of the API, the login command is chosen server-side from an allowlist (never the browser),
  and the login subprocess is scrubbed of Cairn's own secrets (`CAIRN_AUTH_TOKEN`, `GARMIN_PASSWORD`)
  before it runs. An active login is also torn down cleanly on server shutdown.

## [0.4.0] — 2026-06-17

The first release with **endurance & running as a first-class discipline** — Cairn now coaches
lifting, running, or a hybrid of both — folded together with the open-source launch hardening that
landed since 0.3.0.

### Added
- **Endurance & running, first-class** — set your **primary discipline** (strength / endurance /
  hybrid) and an **endurance goal**: a dated **race** Cairn periodizes a conservative ramp + taper
  toward, or a **standing** readiness target with no date ("stay 10k-ready" — maintain, don't peak).
  The Brief, the plan, the coaching read, and the meals all speak to what you're actually training
  for (migrations **v35** / **v37**). `GET /api/endurance-goal` + MCP `get/set_endurance_goal`
- **Plan → Endurance race-coach** — a dedicated tab with a race-countdown / standing-goal banner,
  the current phase (base → build → sharpen → taper), and this week's run shaping
- **Applyable run prescriptions** — the coach hands back the week's runs (easy / tempo / intervals /
  long, each with distance, duration, and target zone) as a draft you approve; applying attaches
  each run to its day **surgically**, leaving strength work intact (`repo.setWeeklyRuns`)
- **The runner loop closes** — a synced Garmin run reconciles against the run that was prescribed:
  Today shows "**N of M km this week**" compliance in plain words (never a percentage), a prescribed
  run that already synced flips to a calm done card ("✓ Easy run — 8.2 km · synced from Garmin ·
  mostly Z2"), and next week adapts **conservatively** to actual mileage (fell short → hold, never
  make up missed volume). `GET /api/run-compliance`, `GET /api/cardio` (+ MCP mirrors)
- **Day-type-aware Today** — the day reads **TODAY · A RUN**, **TODAY · LIFT + RUN**, or a lift day,
  with cardio floated to the top on run days, plus a quiet Garmin **sync-trust** line ("synced 2h
  ago · Sync now")
- **Endurance progress & PRs** — Progress → Endurance shows weekly mileage, moving time, longest
  run, time-in-zone, and pace trend, plus endurance PRs; VO2max, resting HR, and HRV join the
  connected brain as optimal-zone markers (never a 0–100 score). `GET /api/endurance-prs` + MCP mirror
- **Agentic "How to do it"** — tap any exercise for a generated, plain-language explanation of how
  to perform it well, alongside its est-1RM trend and history
- **The week ahead on Today** — a calm forward look at the next few days, so today's read sits in context
- **Connected-brain visibility** — cached research evidence is now discoverable: a "see the evidence (N)"
  count on directives, a calm Settings toggle to enable research, and a quiet "What Cairn has noticed" card
  surfacing the durable suggestion→outcome learnings. `GET /api/evidence/summary`, `GET /api/learnings`
  (+ MCP mirrors). Pull-never-push, no scores
- **Structured injury impacts** — an active injury now links to the exercises it loads, with calm swap
  suggestions (deterministic; suggestion-not-gate). `GET /api/injury-impacts` + MCP `get_injury_impacts`,
  surfaced in Me→Life
- **Structured health export** — `GET /api/health-export` + MCP `get_health_export`: a portable,
  FHIR-inspired markers/observations summary in optimal-zone framing (no scores), to hand a physician or
  another tool; "Export health summary" in Me→Health
- **Garmin reconcile-now** — a calm Today card when the watch logged a strength session Cairn hasn't
  linked yet; one tap reconciles it. `GET /api/garmin/unreconciled` + MCP `list_unreconciled_garmin_strength`
- **Per-task agent routing** — optionally pin a task to a specific agent (chat → one, meal drafts →
  another) in Settings (migration **v34**); "Auto" everywhere keeps today's rotation
- **Linter, smoke test & positioning** — `biome` wired (`npm run lint` / `npm run format`, no tree-wide
  reformat); `npm run smoke` boots the server and exercises key flows over HTTP (kept out of the offline
  `npm test`); `docs/WHY-CAIRN.md` (vs MacroFactor / Oura / "ChatGPT + a spreadsheet")
- **Polish** — empty/degraded-state audit (incl. a markers-loader fix so it never sticks on a placeholder
  when offline), calm motion on the new cards, and a `seed:demo` refresh that populates the new surfaces.
  PWA cache `cairn-v68`
- **Weekly read card on Today** — the standing `weekly_read` ("how the week went + the one change")
  now surfaces as its own calm, editorial card under the Brief: a sage "THE WEEK · Jun 15–21" masthead,
  the read in Fraunces display, and the keystone `next_step` set apart as a terracotta "One change"
  well. It has a dedicated slot so a newer connection insight never buries it; the one-at-a-time
  connection insight sits below as the smaller aside (one `/api/insights` fetch split into both).
  Pull-never-push, with a weekend-gated client fallback to the proactive scheduler
- `docs/QUICKSTART.md` — five-minute getting-started path
- `docs/DEPLOYMENT.md` — Tailscale, HTTPS PWA, Pi, and backup guidance
- `CODE_OF_CONDUCT.md` and GitHub issue/PR templates
- **Family-aware meals + allergy/diet hard-exclusions** — structured allergies + dietary
  restrictions on the athlete and each family member (migration **v33**); meal/swap/recipe
  prompts hard-exclude declared allergens (safety) and add optional kid-friendly household mods
- **One-command quickstart** — `./quickstart.sh` (Docker-or-Node) + `scripts/quickstart-rpi.sh`
- **Cloud sandbox** — portable `.devcontainer/` + `docs/SANDBOX.md` (Daytona / Codespaces / Gitpod)
- **iCal plan export** — `GET /api/plan.ics` + MCP `get_plan_ics`; subscribe-able weekly plan (pull-not-push)
- **Last-night sleep/HRV in the Brief** — `repo.latestSleep()` names last night's architecture in plain words
- **Optional rate limiting** — per-IP fixed-window cap on `/api` + `/mcp`, gated on `CAIRN_AUTH_TOKEN`
  (`CAIRN_RATE_LIMIT` / `CAIRN_RATE_WINDOW_MS`)
- **Reference indexes** — generated `docs/API.md` (147 routes) + `docs/MCP-TOOLS.md` (121 tools) via
  `npm run docs:index`
- **Apple Health / Oura / Whoop** — `docs/APPLE_HEALTH.md` Shortcut guide for `/api/health-metrics`
- **Backup template** — `scripts/backup-example.sh` (cron-friendly, rotates exports + DB snapshots)
- **Supplement understanding** (not a daily log) — say it once in plain words ("creatine daily, omega-3,
  some D, whey occasionally"); a deterministic KB approximates name/dose/cadence + the markers each touches
  and the connected brain folds it into meals/training/marker reads. Chat `log_supplement`, `/api/supplements`,
  MCP tools, and a "What you're taking" card in Me→Health
- **Frictionless onboarding** — first run is one optional free-text intro (or Skip) → `/api/onboard`
  understands + applies profile/about-me/supplements/injuries/memories in one pass; no question barrage

### Changed
- **Information architecture & desktop** — the elite-launch IA restructure plus a responsive
  **two-column desktop layout**, so the phone-first PWA uses the wider screen on a laptop
- **Proposals UX** — applying a training proposal now retires its sibling open drafts (server-side
  `superseded`, distinct from a user discard), older Coach items fold behind a "Show earlier"
  disclosure, an applied proposal shows a clear "✓ Applied to your plan" confirmation, and
  plan-proposal drafting runs through an elite async loader instead of blocking
- **Modular frontend & data layer** — the two largest files were split for maintainability,
  behavior-preserving: `public/app.js` (~10k lines) → ten ordered modules under `public/js/`
  (`01-core` … `10-boot`), loaded as classic scripts that share one global scope (no bundler;
  the split concatenates byte-identical to the original); `src/repo.ts` (~7k lines, 251 exports)
  → 14 domain modules under `src/repo/` behind a re-export **barrel**, so external `./repo.js`
  imports are unchanged. Verified by `tsc` + 185 tests + 21 smoke assertions + an in-browser
  pass over every tab. PWA cache `cairn-v70`
- `package.json` — removed `private: true` for public OSS signal
- `CLAUDE.md` — schema version (v34), new surfaces, and service-worker version kept current
- **E1 closed by design** — in-app food-photo logging already lives in Chat (camera → `/api/chat` →
  the agent reads the plate, emits `log_food`, note written with the photo attached) and is
  **deliberately scoped there**: photo/voice capture is occasional and as-needed, not spread across
  surfaces; food shown elsewhere is **inspiration, not a "log this" button**
- Removed the orphaned `maybeBuildStarterPlan` (dead since the onboarding rewrote first-run as one
  free-text intro); doc-drift fixes

### Fixed
- **Onboarding** — first-run is a calmer hybrid: a few quick taps (age, training days/week, a
  goal) plus one optional free-text note, composed into a single intro through the agentic
  `/api/onboard` (nothing is lost without an agent — the endpoint keeps a deterministic base).
  Replaces a single free-text box whose welcome line rendered as a shouty wall of tracked
  ALL-CAPS (a full sentence in the `.modal-sub` kicker style)

### Notes
- **Agent CLIs are not version-pinned.** The container installs the latest Claude / Codex /
  Antigravity / Grok CLIs at image-build time (`cairn-update-agent-clis`), and the app can
  self-update them at runtime. Chat token-streaming is verified for Claude and Grok (Grok 0.2.51);
  Codex delivers only a complete `item.completed` (no token deltas) and Antigravity has no headless
  streaming flag, so both stay one-shot. Pin via the Dockerfile `INSTALL_*` build args if you need a
  reproducible CLI set.

## [0.3.0] — 2026-06-16

### Added
- **Today "Lately" feed** — strength sessions and cardio activities merged, newest-first;
  Garmin-linked rows carry HR zones, effort, and body-reaction detail
- **Chat history overlay** — scrollable read-only past conversations; left-aligned bubbles
- **Streaming chat** — token streaming for Claude and Grok headless CLIs; durable
  `chat_turns` queue survives reload/restart
- **Workout lifecycle** — finished-session done card, tap-to-edit history, `reopenSession`,
  `updateSet`, `deleteExercise` guards
- **Trust layer** — apply-path clamp guardrails, evidence surface, agent health telemetry
- **Connected brain** — marker trends/forecasting, directive feedback memory, proactive
  scheduler (pull-never-push)
- **120-test** offline harness covering constitution-critical cores

### Changed
- Service worker auto-activates on deploy (`skipWaiting` + one-shot reload)
- PWA cache `cairn-v61`

### Fixed
- Chat strips agent tool-narration before the reply marker reaches the bubble
- Segmented sub-nav scrolls when pills overflow (no clipped "Calendar" tab)

[Unreleased]: https://github.com/zilet/cairn/compare/v2.1.8...HEAD
[2.1.5]: https://github.com/zilet/cairn/compare/v2.1.4...v2.1.5
[2.1.4]: https://github.com/zilet/cairn/compare/v2.1.3...v2.1.4
[2.1.3]: https://github.com/zilet/cairn/compare/v2.1.2...v2.1.3
[2.1.2]: https://github.com/zilet/cairn/compare/v2.1.1...v2.1.2
[2.1.1]: https://github.com/zilet/cairn/compare/v2.1.0...v2.1.1
[2.1.0]: https://github.com/zilet/cairn/compare/v2.0.0...v2.1.0
[2.0.0]: https://github.com/zilet/cairn/compare/v1.9.1...v2.0.0
[1.8.1]: https://github.com/zilet/cairn/compare/v1.8.0...v1.8.1
[0.7.0]: https://github.com/zilet/cairn/compare/v0.6.1...v0.7.0
[0.6.1]: https://github.com/zilet/cairn/compare/v0.6.0...v0.6.1
[0.6.0]: https://github.com/zilet/cairn/compare/v0.5.1...v0.6.0
[0.5.1]: https://github.com/zilet/cairn/compare/v0.5.0...v0.5.1
[0.5.0]: https://github.com/zilet/cairn/compare/v0.4.0...v0.5.0
[0.4.0]: https://github.com/zilet/cairn/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/zilet/cairn/releases/tag/v0.3.0
