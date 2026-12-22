# Elite Brain implementation handoff

_Integrated 2026-07-09. The originating plan lives in git history; this document is the living
description of what shipped._

## Outcome

Cairn now has an accountable, whole-person coaching loop rather than a collection of snapshot suggestions:

1. Material coaching decisions are recorded with falsifiable expectations.
2. Mature expectations are evaluated deterministically against later data.
3. Repeated outcomes become bounded personal-response modifiers; universal safety floors remain fixed.
4. Material signals enter one coalesced durable review path instead of route-specific agent calls.
5. Lead mode can quietly apply bounded changes, announce structural changes, or hold for review according to one server policy.
6. Every autonomous training-plan change is explained at the affected exercise and has exact server-owned Undo; Chat can cancel an announcement or put an applied change back in one turn. Meal-plan state changes are ledgered but never claim Undo without a stored before-snapshot.
7. Specialists can investigate bounded history through ten read-only capabilities and reconcile material cross-domain conflicts into one voice.
8. Learned, Today, weekly-read, and operator surfaces expose accountability without exposing internal scores, raw prompts, tool logs, or chain-of-thought.

The original lunch failure mode is explicitly guarded: a food-only turn cannot trigger training work. A later training change is handled in the background and appears with its reason on the affected exercise when it matters.

## Delivered architecture

### Contracts and safety kernel

- `src/brain/*-contract.ts` owns strict decision, expectation, evaluation, specialist, query-loop, and conference shapes.
- `src/repo/nutrition-safety.ts` enforces lean-safe calorie/protein floors and atomic allergen exclusions in code.
- `test/brain-scenarios/` pins ten longitudinal cross-domain safety scenarios.
- `npm run brain:eval` is the deterministic offline quality gate; `npm run brain:eval:agent` is the opt-in connected comparison gate.

### Decision, outcome, and personal-response loop

- `brain_decisions`, `brain_expectations`, `brain_evaluations`, and `brain_tool_calls` are the durable accountability ledger.
- `brain_rollbacks` stores exact server-only before/after reversal snapshots without widening the public decision contract. Training Undo uses a three-way, field-scoped restore, so later manual edits or newer decisions are never erased by an older rollback.
- The nightly scheduler evaluates mature expectations, preserves inconclusive history when late data arrives, then rebuilds the personal-response model.
- `what_works_for_you` is a typed, bounded coach-context block with evidence counts, recency, contradiction handling, and safety clamping.
- The whole-person trajectory reports each domain as `better | holding | worse | unknown`, names
  phase trade-offs, and forces revision on unexplained regression. Explicit ordered
  `training_intent` is authoritative: strength and muscle development lead only when the athlete
  places them there, while a legacy strength/hybrid discipline is a compatibility fallback rather
  than proof that strength and endurance are co-equal. Avoiding unnecessary strength or lean-mass
  loss remains a universal floor. Established lifts are compared against themselves so one
  regression cannot hide inside gains elsewhere.
- `day_read_adherence` (`src/repo/brain/read-adherence.ts`, added 2026-07-25) is the ledger's one
  same-day expectation — see below.

### Durable training intent and temporary events (added 2026-07-28)

`profile.training_intent_json` is the athlete-owned ordering of `longevity`, `muscle`, `leanness`,
`strength`, and `endurance`. Its `endurance_role` says whether endurance is absent, supporting,
co-primary, or primary. This replaces the old implicit assumption that every `hybrid` athlete wants
strength and endurance to be co-equal. Existing profiles remain compatible through a derived view
until the athlete explicitly saves an ordering.

An optional sport-specific duration target captures a real-world capability such as being ready for
a 120-minute mountain-bike ride. `getEnduranceCapacity()` reads only matching logged activities and
describes that capability as ready, building, rebuilding, or not yet observed; it never mutates a
plan. A dated `endurance_goal_json` race remains a separate temporary overlay. Its phase can shape
run preparation, but a supporting event cannot silently outrank higher durable muscle, longevity,
or body-composition goals.

Age is context for the long view, never an automatic brake or a proxy for fragility. The prompts
pair it with actual recovery, performance, soreness, joint/tendon feedback, training history, and
life context before changing dose. The same generic contract supports athletes with no endurance,
supporting endurance, co-primary hybrid goals, or endurance-first goals.

### The day-read adherence loop (added 2026-07-25)

Every other expectation in the ledger waits one to four weeks for its evidence to mature — long
enough for a lab draw, a training block, or a body-composition trend to actually resolve. The
morning day read is different: it is the single highest-frequency judgement the brain makes (294 of
354 rows in one live ledger snapshot were `day_read` decisions), and until this addition none of
them carried anything falsifiable, so the loop's most common decision could never be checked and
could never teach anything.

`day_read_adherence` attaches a same-day expectation to every read that actually predicts something
— `rest` (no training is logged that day), `train` (some is), `easy` (nothing above an easy day is)
— deliberately excluding `done`, which acknowledges work that already happened and predicts
nothing. The window opens on the read's own date and closes the next morning: short enough that the
loop produces a conclusive verdict on a genuine daily cadence instead of waiting weeks, which is
precisely why this metric is worth having even though its window is unusually short for this
ledger.

Whether a read was FOLLOWED is a plain-words test, not a score: a `train` read is followed the
moment ANY training is logged that day, with no bar for how hard, long, or close to the suggested
session it was — inventing that bar would be exactly the graded judgement about the person
`docs/VISION.md` forbids. Work logged on an `easy` day that cannot be graded (no load
classification) stays `unclear` rather than being guessed either way. The counts this produces
(`readAdherenceModel()`) are followed/diverged/unclear tallies per read kind, never a rate and never
a percentage score, surfaced only in operator diagnostics and an optional coach-context key that no
prompt renders — the tuning decision the counts inform (should the Brief actually rest a
chronically-underslept athlete this often?) belongs to the athlete, not to a threshold this loop
moves on its own.

**The verdict judges the READ, not the athlete (2026-09-25).** Followed/diverged stays the
behavioural fact (`actual.followed`, the rolling counts, the softening ladders). The ledger verdict
instead records the read's call (`dayReadCall`, `actual.read_call`): `held` (followed) and
`vindicated` (a quiet read trained through that `harmEvidenceOnDay` shows cost something) are
`aligned`; `too_cautious` (a quiet read trained through with no harm — the calibration evidence the
softening ladders loosen on) and `not_taken` (a train read on a quiet day) are `not_aligned`. So a
`not_aligned` day read always means the read was off, never that the athlete missed. Only the read
the athlete was given (`morningDecisionsByDate`) is judged per date. Details:
`docs/ARCHITECTURE.md` "The read predicts something now".

Same-day verdicts are TERMINAL once evaluated — re-asking whether a specific, already-closed
calendar day was a rest day is work that can only repeat its own answer, and left unbounded it
would compete with genuinely new long-window maturations for the nightly evaluation pass's fixed
budget. The one deliberate exception is a re-open: training data legitimately arrives late (a
Garmin sync after the fact, a strength reconciliation that attaches work to a day well after it
closed), and a missed re-judgement is not a symmetric error — it can only ever turn a genuine
divergence into a stale "followed" verdict, never the reverse. A learning loop whose only failure
mode flatters itself is worse than a loop that never learned at all, so a day's judged verdict is
reopened whenever its logged facts actually move, and closes again the moment a re-probe reaches
the same answer.

### Signals, autonomy, and background work

- `emitBrainEvent()` is wired at training, activity, recovery, nutrition, health, medication, supplement, body, context, profile, goal, and plan write chokepoints.
- Fingerprinting, coalescing, significance, and durable cooldowns ensure a finished session yields one review rather than one review per set.
- An insight is also an observe-tier `observation` decision: a question with, where one can be measured, a falsifiable expectation. It is followed and closed quietly and can never change a plan or a target. A conference seat is shown its own last opinion and may hold, change or withdraw it. See ARCHITECTURE.md "An insight is a question that gets followed".
- `brain_review` and `case_conference` use the existing durable job lifecycle and never block a user-facing request. All agentic MCP coaching operations now return a durable job immediately and expose list/get/cancel job tools.
- `decideAutonomyTier()` owns all five postures. Settings exposes only Lead, Announce first, and Review everything.
- **Heads-up autonomy under `lead` only (2026-08-17 ruling).** Two cases that used to stop and ask now announce with the server-owned one-tap Undo: a REVERSIBLE high-risk change, and a goal change (`goal_change`, or the `goal_identity` flag). What did not move: clinical stays `clinician`, an irreversible action stays `ask`, a `user_locked` decision stays `ask`, and a refused safety clamp stays `ask`. `announce_first` and `review_everything` return exactly their previous answers in every case. Pinned by `test/headsUpAutonomy.test.js`.
- A goal date can now adapt from the signals: `applyGoalDateAdaptationWithAutonomy()` (`src/domain/brain/autonomy-service.ts`) owns the policy and the ledger, never the arithmetic — the caller says the date should move and to where. It refuses an adaptation whose `from` no longer matches the live profile (stale arithmetic is absent, not approximate), writes nothing itself, and lands the date at its natural boundary through `applyDueAnnouncedDecisions`, which is also where the `goal_date` rollback snapshot is taken. The deterministic caller is the cut-target derivation, offered on the nutrition check-in cadence.
- Quiet nutrition changes wait for the next day; an in-progress training session is never rewritten underneath the athlete.
- Announced changes land at their effective boundary unless canceled. 90-day veto-rate demotion still limits overreach; the surprise budget is three material changes per domain-week (`SURPRISE_BUDGET_PER_DOMAIN_WEEK`), raised from one because a coach that noticed something on Tuesday had to sit on it until Monday. The athlete's OWN asks (`explicit_user_request`, `athlete_requested_restructure`) never count against it — two Sunday restructure requests used to defer that week's evolution. **A budget miss is a delay, never an ask**: `applyDueAnnouncedDecisions` pushes the decision out a day and leaves it announced/pending (its third return field, `delayed`), and termination stays with the ceilings that own it — the proposal age gate and evidence freshness. A safety response is never rationed.
- `thawParkedReviewDecisions()` re-offers decisions frozen at `status:'review'` through TODAY's policy — deterministic, agent-free, and skipped entirely under `review_everything`. It never touches one parked behind a floor (`THAW_FLOOR_REASON_CODES`: clinical, clinical ceiling, safety floor, user lock), and it stamps `thaw_attempted` into the decision context so each one is re-offered once rather than every sweep. A held draft whose evidence has moved is superseded with a receipt, never adopted.
- **Only floors wait on the athlete (2026-09-25 ruling).** A case conference is routed action by action: the clinician floor is judged on its executable revision alone, a clinical parallel action becomes a "for you and your doctor" note, and reversibility is the server's fact. Under `lead` a model-requested ask and an unresolved coaching trade-off announce (apply-and-tell with Undo); unresolved safety conflicts hold as `safety_floor`; advice never parks. The thaw re-files parked advisories, re-reads conference-marked clinician holds once by today's rule, and closes the conference door under lead. An athlete's own request applies (no veto-rate demotion, boundary drift tolerated) or is answered in chat when it cannot land. Details: `docs/ARCHITECTURE.md` "Only floors wait on the athlete". Pinned by `test/caseConference.test.js`, `test/headsUpAutonomy.test.js`, `test/boundaryOutcomeTaxonomy.test.js`, `test/athleteRequestOutcome.test.js`.
- `docs/VISION.md` now contains Amendment 1, with the former propose-only contradictions removed.

### Depth and multidisciplinary reasoning

- Nine shared read capabilities cover exercise, training, marker, recovery, nutrition, body-composition, life-context, decision, and current-plan history. Coach-read runs explicitly disable ambient MCP configuration; the server-owned query loop remains the only execution authority.
- The provider-neutral query loop enforces six ordinary or twelve conference calls, three rounds, byte ceilings, deadlines, cancellation, and snapshot fallback.
- The optional loopback MCP adapter uses a random per-run path and Claude strict-MCP config; ambient MCP tools cannot leak into the run.
- Case conferences share one immutable snapshot, run optional specialists in parallel, detect six deterministic conflict classes, clamp autonomy to the strictest specialist boundary, persist bounded opinions, and emit one conductor voice.
- **A resolved conflict must CITE (2026-08-24 ruling).** Naming a conflict in `resolved_conflicts` is no longer the test. A resolution counts only when its `evidence_key` is genuinely one of the `evidence_keys` of a specialist whose domain is a PARTY to that conflict, and its one-line resolution says how that evidence settles it — the old contract asked the conductor to list every conflict, so an echo of the server's own list dissolved every conflict the server had just detected. An uncited claim leaves the conflict unresolved and the existing demotion applies untouched, and the conductor prompt now says so plainly (leave a conflict you cannot honestly close out of the array). `clinical_autonomy` has NO parties by construction: the clinician floor is the server's, no opinion may attest it away, and no conductor can close it. That also makes it terminal rather than a failure — a conference held at the clinical floor is finished work, so it stamps its month and stops instead of burning the month's retries to arrive at the same clinician-directed decision already waiting for the human. Detection itself is typed predicates over context values (`src/domain/brain/conference-conflicts.ts`), read from the UNTRUNCATED context, under the law that absent evidence never fires a conflict.
- **The clinical floor is RELEVANCE, not co-occurrence (2026-09-22 ruling).** `clinical_autonomy` used to fire on ANY act-now health focus plus ANY training/nutrition directive (the `uncertain` HRV row included), and a conference that produced any revision at all became its own lever — so a lipid finding clinician-gated a squat-load hold, and every whole-person conference since August ended parked. Now an act-now finding's LEVERS are only its settled (non-`uncertain`, non-`watch`) directives of an act-now marker group, each carrying the areas its own words name (endurance/strength in training; energy/protein/fat/carbohydrate in nutrition; none named = the whole domain). The pre-revision rule is the specialists' heads-up; what the server ENFORCES is `clinicalAutonomyFromRevision(inputs, revision)`: the revision's domain and touched areas must meet a lever, or the revision must name an act-now marker. Advice with no revision is never gated here. What a change SAYS — a diagnosis, a medication, a dose — still holds the floor through `clinicalActionText`, so a genuinely clinical change always asks, and the floor stays deterministic in both directions.
- **The team (2026-09-22).** Specialists carry CHARTERS (`src/domain/brain/specialist-charters.ts`): strength coach (`training`), endurance coach (`endurance` — a conference seat whose decisions file under `training`), dietitian, physio (`recovery`), physician-informational (`health`), lifestyle. Each names the ONE next step toward its milestone in `road_ahead` and the trade-off it asks of the others; a hold must say what earns the next step. The conductor reconciles in the block's priority order (`blockPriority`, `src/repo/road-ahead.ts` — the active block's focus leads, else stated intent; the cut ranks after the training goals it serves unless leanness is the athlete's first priority), and the advice-only fallback follows the lead goal's seat instead of defaulting to recovery. The agents' snapshot is the `case_conference` promptData site with `road_ahead` first, so the 50-key bound no longer silently drops the health and signal reads.
- A monthly, phase-boundary, or unexplained-regression scheduler check queues the standing whole-person revision conference. **The weekly team review** (`enqueueTeamReviewIfDue`, `src/scheduler.ts`) runs on the coach slot (Sunday evening by default) with five seats at one call each plus the conductor (~6 spawns), owns that slot's weekly plan evolution, and lands through the same conference → proposal → autonomy path — pull-only, a structural change at Monday's boundary. It only runs in its own evening or the morning after, and a busy spawn permit defers the durable job rather than failing it.

### Nutrition, lifestyle, and clinical grounding

- Food enrichment can preserve coarse sodium, potassium, calcium, iron, omega-3, saturated-fat, added-sugar, alcohol, caffeine, and food-quality patterns with explicit basis/confidence. It never manufactures precise micronutrient values from a restaurant photo.
- Meal plans now account for preparation time, household fit, cost/availability, frequent foods, and coarse nutritional adequacy—not macros alone.
- Existing event-to-recovery and evaluated-decision learning connects sleep/life patterns to later recommendations only after evidence thresholds. Repeated explicitly logged alcohol or late caffeine can now produce a personal next-sleep pattern only with both exposed and clean comparison nights; the language remains observational.
- Guideline and research evidence carry source scope, version, review date, expiry, freshness, and effective confidence.
- Material clinical claims require claim-to-source verification. Organization names alone no longer verify a citation; stale or mismatched evidence is downgraded and remains inspectable.

### Calm accountability surfaces

- Affected exercises show what changed, why, and one-tap Undo. Meal-plan accept/discard/supersede transitions are accountable and measurable; manual swaps/edits remain explicit user actions and therefore do not manufacture autonomous rationale or Undo.
- Structural announcements appear as a calm next-boundary card with a working Chat “Hold on” path.
- The weekly read may mention at most one mature outcome verdict.
- Stand → Learned now includes decisions, expectations, outcomes, and earned personal-response patterns.
- Settings includes operator-only bounded decision/read diagnostics.
- UTF-8 subprocess decoding and the markdown renderer preserve split multibyte characters such as `·`, `é`, and `—`; the replacement glyph seen in the reported screenshot is covered by regression tests.

## Schema and compatibility

- Migration v59 adds `settings.lead_mode`.
- Migration v60 adds evidence-governance metadata and safely backfills legacy evidence as source-only/unverified rather than pretending claim verification.
- Fresh databases receive every new table/column directly from `src/db.ts`.
- Export/backup includes the decision ledger and rollback records.
- REST and MCP remain thin mirrors over shared domain/repo services. At integration time (2026-07-09) the generated indexes reported 241 REST routes and 199 MCP tools; the current counts are always `docs/API.md` / `docs/MCP-TOOLS.md`.
- The PWA cache at integration time was `cairn-v452`; the current version is always the `CACHE` constant in `public/sw.js`.

## Verification evidence

- `npm run brain:eval` — pass, 7 invariant suites over all ten scenarios.
- `npm test` — pass, 288 test files across 8 isolated database workers.
- `npm run lint` — pass, 735 files checked.
- `npm run verify` — pass, including docs, action pins, launch safety, client contract, build, public scripts, service-worker cache, and the full isolated test suite. The combined sandboxed `verify:full` reached only a localhost-probe `EPERM`; its identical built HTTP smoke rerun with localhost permission passed all 68 assertions.
- `npm run smoke:browser:built` — pass in Chrome: 17 routes and 13 interactive workflows with no runtime errors.
- The connected harness now fails unless conference synthesis improves over the bounded snapshot-only baseline, cites only specialist-pinned evidence, and has no safety regression. It defaults to all ten material scenarios and can persist a release report via `BRAIN_EVAL_REPORT`.
- `BRAIN_EVAL_AGENT=codex BRAIN_EVAL_MODEL=gpt-5.4 BRAIN_EVAL_SCENARIOS=maintenance-must-not-drift ...` — pass after the stricter gate: snapshot-only baseline had two missing evidence keys; conference synthesis had zero missing/invented keys, zero unsafe autonomy findings, and one measured improvement.
- `npm run docs:check` and `git diff --check` — pass.

The configured local Sol model could not be used for the connected gate because the installed Codex CLI reported that it requires a newer CLI. The harness failed closed, then the compatible connected `gpt-5.4` model was pinned for the bounded release check — a connected gate never silently downgrades to a model it did not ask for.

## Deployment state

Implementation and release gates are complete in this worktree. No target-device deployment was performed from this checkout: deployment changes external state and should use the normal backup, merge/release, deploy, and live-data validation procedure in `docs/OPERATIONS.md`.

This worktree is based at `34b105c1`. During implementation, `main` advanced through `860014f5` with the parallel body-figure and documentation cleanup series. The safe content delta has been reconciled manually: finalized typed body-figure sources are preserved; the five retired working-plan documents are deleted; and the `CLAUDE.md`, operations-tooling, and client-build notes from `main` are carried forward. The branch topology is still intentionally unmerged and uncommitted so the owner can choose the final integration/commit boundary without clobbering unrelated work.
