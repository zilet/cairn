import { db } from "../db.js";
import { emitEnrichTransition } from "../enrichBus.js";
import { getSettings } from "./settings.js";
import {
  authoritativeGroup,
  canonicalGroup,
  classifyMuscleGroup,
  cleanExerciseName,
  detectExerciseMode,
  expandedExerciseKey,
  getExerciseAlias,
  implementRelaxedExerciseKey,
  isPlaceholderExerciseName,
  normalizeExerciseName,
  normalizedExerciseKey,
  progressionLineageIds,
  resolveExerciseName,
  resolveGroup,
  setExerciseAlias,
  shouldAutoApplyMerge,
  validateExerciseMergePlan,
} from "./exercise-canon.js";
import {
  getExerciseGuideByExerciseId,
  getGuideSuggestionForExercise,
  repointGuidesOnMerge,
} from "./exercise-guide.js";
import { isValidGarminRef, mapExerciseToGarmin, sameExerciseIdentity } from "./garmin-exercise-map.js";
import { type ExerciseInput, validInputProfile, withExerciseInputs } from "./exercise-input.js";
import { EXERCISE_PROFILE_RULES_VERSION, exerciseProfileRead, getExerciseProfile, PROFILE_GROUP_CORRECTION_CONFIDENCE } from "./exercise-profile.js";
import { recordExerciseGroupCorrection } from "./exercise-group-corrections.js";
import { curatedMuscleGroup, muscleCreditsShared } from "./muscle-credit.js";
import { getProgress } from "./sessions.js";
import { addDaysISO } from "./shared.js";
import { withSqliteSavepoint } from "./sqlite-savepoint.js";
import { bumpTrainingDataVersion } from "./training-cache.js";
import { copyFlat, memoKey, requestMemo } from "./request-memo.js";
import { exposureCounts, exposureEasing, fellShortOfStepBack } from "./lift-comparability.js";
import { sessionWorkingLoad } from "./working-load.js";

// ---------- exercises ----------
const EXERCISE_MODES = ["reps", "timed"];

export interface ExerciseRow {
  id: number;
  name: string;
  muscle_group: string | null;
  /** Who set `muscle_group` (see MuscleGroupSource); null while there is no group. */
  muscle_group_source?: string | null;
  constraint_note: string | null;
  mode: string | null;
  created_at?: string;
  cues?: string | null;
  equipment?: string | null;
  enrichment_status?: string | null;
  garmin_category?: string | null;
  garmin_exercise?: string | null;
  garmin_map_status?: string | null;
  /** The last date this lift was logged — lets a picker open on what was trained last. */
  last_logged?: string | null;
  suggested_name?: string | null; // an agent's cleaner title waiting for a yes/no (renameExercise)
  refused_name?: string | null; // the suggestion a person declined — never parked again
  input_profile?: string | null; // stated log-row profile override (loaded|bodyweight|mobility); NULL = derived
  per_side?: number | null; // stated per-side dose override (1/0); NULL = read from the name
  /** What the log row asks for — derived unless stated (repo/exercise-input.ts). */
  input?: ExerciseInput;
}

function validMode(mode: any): string | undefined {
  return typeof mode === "string" && EXERCISE_MODES.includes(mode) ? mode : undefined;
}

// ---------- muscle-group provenance ----------
// Who decided a lift's group decides who may change it:
//   user        a person set it (REST, MCP, the exercise sheet). Nothing else ever overwrites it.
//   table       the curated tables agree on this exact lift (muscle-credit.ts curatedMuscleGroup).
//   classifier  the name regex guessed it at insert. The agent may correct it.
//   agent       enrichment or Tidy named it. Final for agents: a later agent pass never flips it.
//   legacy      set before provenance existed, by anyone. Treated as possibly a person's choice.
// An agent writes only over an empty/unreadable group or a classifier guess. The deterministic
// re-check (recheckExerciseGroups) re-derives classifier/table rows and corrects legacy/agent
// rows only where the stored group is not a mover of that lift at all.
export type MuscleGroupSource = "user" | "table" | "classifier" | "agent" | "legacy";

// The group a name earns with no agent and no person: the curated answer when the tables
// are unanimous, else the classifier's guess, else nothing.
export function deterministicGroupFor(name: string): { group: string; source: MuscleGroupSource } | null {
  const curated = curatedMuscleGroup(name);
  if (curated) return { group: curated, source: "table" };
  const guess = classifyMuscleGroup(name);
  return guess ? { group: guess, source: "classifier" } : null;
}

// The one system writer for a group (a person's edit goes through updateExercise). A changed
// group re-grades lifts in program-state, exactly as a person's edit does.
function writeMuscleGroup(id: number, group: string | null, source: MuscleGroupSource | null): void {
  db.prepare(`UPDATE exercises SET muscle_group = ?, muscle_group_source = ? WHERE id = ?`).run(group, source, id);
  bumpTrainingDataVersion();
}

// May an agent's answer replace this row's group? Never a person's; always an empty or
// unreadable group; otherwise only the classifier's guess. An agent's own earlier answer, a
// unanimous table answer and a legacy value all stand.
export function agentMayWriteGroup(row: { muscle_group?: string | null; muscle_group_source?: string | null }): boolean {
  const source = row.muscle_group_source ?? null;
  if (source === "user") return false;
  if (canonicalGroup(row.muscle_group ?? null) == null) return true;
  return source === "classifier";
}

// Apply an agent's group to one row under that rule. True when the stored group changed.
export function applyAgentMuscleGroup(id: number, proposed: string | null | undefined): boolean {
  const group = canonicalGroup(String(proposed ?? "").trim() || null);
  if (!group) return false;
  const row = getExercise(id);
  if (!row || !agentMayWriteGroup(row)) return false;
  if (row.muscle_group === group) return false;
  writeMuscleGroup(id, group, "agent");
  return true;
}

// Is `group` a mover of this lift at all (any credited share, touched included)? A legacy or
// agent group that is not is a filing error, not a defensible choice: "Close-Grip Bench Press"
// under forearms. Dips under chest IS defensible (the chest is a real second mover).
function groupTrainedByLift(name: string, liftPrimary: string, group: string): boolean {
  return muscleCreditsShared(name, liftPrimary).some((c) => c.group === group);
}

// The group a high-confidence agent profile would move a legacy row to, or null. See
// recheckExerciseGroups. A legacy group may be a person's choice made before sources were
// tracked, so an agent's word alone never moves it: the curated tables must POSITIVELY name
// the same group. Tables silent (or naming another group) → no correction.
function legacyGroupProfileTarget(id: number, storedRaw: string | null, curated: string | null): string | null {
  if (!curated) return null; // the tables have no opinion: the legacy group stands
  const profile = getExerciseProfile(id);
  if (!profile || profile.source !== "agent") return null; // none, or a person's: hands off
  if (profile.confidence !== PROFILE_GROUP_CORRECTION_CONFIDENCE) return null;
  if (profile.rules_version < EXERCISE_PROFILE_RULES_VERSION) return null;
  const target = profile.primary_group;
  if (!target) return null;
  if (curated !== target) return null; // the curated tables outrank the profile
  if (canonicalGroup(storedRaw ?? null) === target) return null;
  return target;
}

export interface GroupRecheckChange {
  id: number;
  name: string;
  from: string | null;
  into: string;
  source_was: string | null;
}

// The deterministic re-check: where the curated tables settle a lift unanimously, a
// classifier/table/empty group follows them, and a legacy or agent group follows them only
// when it names a group the lift does not train at all. A person's group is never touched,
// and a name the tables do not settle is left as it is. Idempotent.
export function recheckExerciseGroups(): { updated: number; changes: GroupRecheckChange[] } {
  const rows = db.prepare(`SELECT id, name, muscle_group, muscle_group_source FROM exercises`).all() as Array<{
    id: number;
    name: string;
    muscle_group: string | null;
    muscle_group_source: string | null;
  }>;
  const changes: GroupRecheckChange[] = [];
  for (const row of rows) {
    const source = row.muscle_group_source ?? null;
    if (source === "user") continue;
    const curated = curatedMuscleGroup(row.name);
    // A legacy group (authorship unknown, possibly a person's) follows a high-confidence agent
    // profile only when the curated tables positively agree with it. Never a person's (skipped above), never
    // a lift whose profile a person set, never a lower-confidence or out-of-date profile.
    if (source === "legacy") {
      const target = legacyGroupProfileTarget(Number(row.id), row.muscle_group, curated);
      if (target) {
        writeMuscleGroup(Number(row.id), target, "agent");
        recordExerciseGroupCorrection({
          exercise_id: Number(row.id),
          from_group: row.muscle_group ?? null,
          into_group: target,
          source_was: source,
          reason: "profile",
        });
        changes.push({ id: Number(row.id), name: row.name, from: row.muscle_group ?? null, into: target, source_was: source });
        continue;
      }
    }
    if (!curated) continue;
    const stored = canonicalGroup(row.muscle_group ?? null);
    if (stored === curated) continue;
    const derived = source === "classifier" || source === "table";
    if (stored != null && !derived && groupTrainedByLift(row.name, curated, stored)) continue;
    writeMuscleGroup(Number(row.id), curated, "table");
    changes.push({ id: Number(row.id), name: row.name, from: row.muscle_group ?? null, into: curated, source_was: source });
  }
  return { updated: changes.length, changes };
}

// Tidy's whole deterministic group pass: the unanimous re-check above, then the
// high-precision override table (exercise-canon.ts authoritativeGroup), which always fills
// an empty group and replaces a stored one only when `override` (the person's own Tidy).
// Neither ever touches a person's group, and the override table never argues with a
// unanimous curated answer (it would flip the row back and forth on every Tidy).
export function correctExerciseGroups(opts: { override?: boolean } = {}): {
  updated: number;
  changes: GroupRecheckChange[];
} {
  const changes = [...recheckExerciseGroups().changes];
  const rows = db.prepare(`SELECT id, name, muscle_group, muscle_group_source FROM exercises`).all() as Array<{
    id: number;
    name: string;
    muscle_group: string | null;
    muscle_group_source: string | null;
  }>;
  for (const row of rows) {
    const source = row.muscle_group_source ?? null;
    if (source === "user") continue;
    const auth = authoritativeGroup(row.name);
    if (!auth) continue;
    const curated = curatedMuscleGroup(row.name);
    if (curated && curated !== auth) continue;
    const stored = canonicalGroup(row.muscle_group ?? null);
    if (stored === auth) continue;
    if (stored != null && opts.override !== true) continue;
    writeMuscleGroup(Number(row.id), auth, "table");
    changes.push({ id: Number(row.id), name: row.name, from: row.muscle_group ?? null, into: auth, source_was: source });
  }
  return { updated: changes.length, changes };
}

export function listExercises(): ExerciseRow[] {
  const rows = db
    .prepare(
      `SELECT e.*, (SELECT MAX(s.date) FROM logged_sets l JOIN sessions s ON s.id = l.session_id
                     WHERE l.exercise_id = e.id) AS last_logged
         FROM exercises e ORDER BY e.name`
    )
    .all() as unknown as ExerciseRow[];
  // Every reader (the session card, the add-exercise flow, MCP list_exercises) gets
  // the same answer to "what does this movement's log row ask for".
  return withExerciseInputs(rows as any[]) as ExerciseRow[];
}

// The stored row a name means. An exact spelling (COLLATE NOCASE) wins; on a miss the
// name goes through THE resolver (resolveExerciseName: one alias hop, then the key
// tiers), so "DB Bicep Curl" finds the stored "Dumbbell Biceps Curl" — its constraint
// note, its mode, its group — instead of reading as a lift nobody has trained. A name
// that resolves to nothing is still a miss.
export function findExercise(name: string): any {
  const exact = findExerciseExact(name);
  if (exact || typeof name !== "string" || !name.trim()) return exact;
  const resolved = resolveExerciseName(name);
  return resolved.exercise_id != null ? (getExercise(resolved.exercise_id) ?? undefined) : undefined;
}

// The exact spelling only. For the writers whose MISS must mean "this spelling is not
// stored": the create chokepoint (which runs the resolver itself and records the
// alias), upsert, merge and delete — a delete or merge must never land on a row the
// caller did not name.
export function findExerciseExact(name: string): any {
  return db.prepare(`SELECT * FROM exercises WHERE name = ? COLLATE NOCASE`).get(name);
}

export function getExercise(id: number): any {
  return db.prepare(`SELECT * FROM exercises WHERE id = ?`).get(id) ?? null;
}

export function findOrCreateExercise(name: string, muscle_group?: string, constraint_note?: string, mode?: string, opts: { apartFrom?: string } = {}): any {
  // Exact name already exists — reuse it (and land its casing while we are here).
  const existing = findExerciseExact(name);
  if (existing) return retitleCasing(existing);

  const norm = normalizeExerciseName(name);
  // Self-alignment writes are a DETERMINISTIC decision by this chokepoint, not an
  // agent's call — they carry source "auto" so the alias list stays readable.
  const selfAlign = (row: any): any => {
    if (row && norm && normalizeExerciseName(String(row.name)) !== norm) {
      setExerciseAlias(norm, String(row.name), "auto");
    }
    return retitleCasing(row);
  };

  // (a) THE resolver decides which stored row this spelling IS: a persisted alias,
  //     a conservative key match ("Leg Extensions" ≡ "Leg Extension"), or an
  //     abbreviation-aware unique hit ("incline db press" → "Incline Dumbbell
  //     Press"). One ladder, shared with every reader — a name that RESOLVES to a
  //     row must never also create one, or the write path and the read path would
  //     disagree about which lift the athlete just logged.
  const resolved = resolveExerciseName(name);
  if (resolved.exercise_id != null) {
    const row = getExercise(resolved.exercise_id);
    if (row) return selfAlign(row);
  }

  // (b) Genuinely new — store a CLEAN display name. Explicit muscle_group/mode still
  //     win; otherwise auto-profile from the cleaned name. A supplied group passes
  //     through canonicalGroup() first so legacy values fold to the taxonomy.
  const cleanName = cleanExerciseName(name);
  // Cleaning can collapse a messy raw onto an EXISTING exercise the raw itself did
  // not reach (e.g. "incline db press 3x10" — the set/rep notation broke every key).
  // Resolve the CLEANED spelling too and reuse the row instead of an INSERT that
  // would hit the UNIQUE(name).
  const cleanResolved = cleanName && cleanName !== name ? resolveExerciseName(cleanName) : null;
  if (cleanResolved?.exercise_id != null) {
    const row = getExercise(cleanResolved.exercise_id);
    if (row) return selfAlign(row);
  }

  // (c) Last resort before the INSERT: the same movement typed with a STATION word
  //     the stored row does not carry ("Cable Rope Hammer Curl" onto "Rope Hammer
  //     Curl"). UNIQUE hit only — and, exactly like the abbreviation tier inside the
  //     resolver, a row whose relaxed key EXTENDS the input's ("DB Bench Press
  //     Incline" over "db bench press") makes the read ambiguous, so this tier must
  //     refuse rather than pick. The pair must additionally clear the merge
  //     validator's safety guards, so it can never fold incline onto flat, an
  //     assisted pull-up onto a strict one, or a timed hold onto a reps lift.
  //     Not when a person asked for this implement in place of `apartFrom`: the station
  //     word is then the change itself, and the lift starts a row of its own.
  const relaxedKey = opts.apartFrom ? "" : implementRelaxedExerciseKey(name);
  if (relaxedKey) {
    const rows = db.prepare(`SELECT id, name, muscle_group, mode FROM exercises`).all() as Array<{
      id: number;
      name: string;
      muscle_group: string | null;
      mode: string | null;
    }>;
    const matches: typeof rows = [];
    let relaxedAmbiguous = false;
    for (const row of rows) {
      const rowKey = implementRelaxedExerciseKey(row.name);
      if (rowKey === relaxedKey) matches.push(row);
      else if (rowKey.startsWith(`${relaxedKey} `)) relaxedAmbiguous = true;
    }
    if (!relaxedAmbiguous && matches.length === 1) {
      const candidate = matches[0];
      const verdict = validateExerciseMergePlan(
        { name, group: muscle_group ?? null, mode: validMode(mode) ?? null },
        { name: candidate.name, group: candidate.muscle_group, mode: candidate.mode }
      );
      if (verdict.ok) {
        const row = getExercise(Number(candidate.id));
        if (row) return selfAlign(row);
      }
    }
  }
  // A group the caller supplied is a person's (only the REST/MCP upsert passes one). Else
  // the curated tables when they settle this exact lift, else the classifier's guess —
  // stamped so a later agent knows which of the two it may correct.
  const derived = muscle_group != null ? null : deterministicGroupFor(cleanName);
  const resolvedGroup = muscle_group != null ? (canonicalGroup(muscle_group) ?? muscle_group) : (derived?.group ?? null);
  const groupSource: MuscleGroupSource | null = muscle_group != null ? "user" : (derived?.source ?? null);
  const resolvedMode = validMode(mode) ?? detectExerciseMode(cleanName);
  const info = db
    .prepare(`INSERT INTO exercises (name, muscle_group, muscle_group_source, constraint_note, mode) VALUES (?, ?, ?, ?, ?)`)
    .run(cleanName, resolvedGroup, groupSource, constraint_note ?? null, resolvedMode);
  // Every genuinely-new movement gets its deterministic Garmin FIT mapping right
  // here, on the INSERT — so seed, plan import and a hand-logged set all resolve one
  // the same way, with no agent involved. The agentic layer only ever refines the
  // long tail this floor could not place (see applyExerciseEnrichment).
  ensureGarminMapping(Number(info.lastInsertRowid));
  // Remembered as a declined name, so no later agent pass folds the two back together.
  if (opts.apartFrom) db.prepare(`UPDATE exercises SET refused_name = ? WHERE id = ?`).run(opts.apartFrom, info.lastInsertRowid);
  return db.prepare(`SELECT * FROM exercises WHERE id = ?`).get(info.lastInsertRowid);
}

// Resolve and store the FIT category/sub-exercise pair for one movement, from its
// name plus whatever tags it already carries. Fill-only: a row already 'mapped' (an
// agent-refined or hand-corrected pair) is left alone, and an unmappable name is
// remembered as 'unmapped' rather than re-scored on every read. Never throws — a
// missing mapping only means that lift isn't included in a write-back.
export function ensureGarminMapping(id: number): { category: string | null; exercise: string | null; status: string } {
  const ex = getExercise(id);
  if (!ex) return { category: null, exercise: null, status: "unmapped" };
  const status = String(ex.garmin_map_status ?? "");
  const already = String(ex.garmin_category ?? "").trim();
  if (status === "mapped" && already) return { category: already, exercise: ex.garmin_exercise ?? null, status };
  if (status === "skipped" || status === "unmapped") return { category: null, exercise: null, status };
  try {
    const hit = mapExerciseToGarmin(String(ex.name), {
      muscle_group: ex.muscle_group ?? null,
      equipment: ex.equipment ?? null,
    });
    const mapped = hit.confidence !== "none" && isValidGarminRef(hit);
    db.prepare(`UPDATE exercises SET garmin_category = ?, garmin_exercise = ?, garmin_map_status = ? WHERE id = ?`).run(
      mapped ? hit.category : null,
      mapped ? hit.exercise : null,
      mapped ? "mapped" : "unmapped",
      id
    );
    return mapped
      ? { category: hit.category, exercise: hit.exercise, status: "mapped" }
      : { category: null, exercise: null, status: "unmapped" };
  } catch {
    return { category: null, exercise: null, status: "unmapped" };
  }
}

// The ONE gate that decides whether a freshly-created movement gets a background
// enrichment job. Both the user-facing upsert and the log-a-set path call it, so
// the "only queue when enrichment is enabled, otherwise record 'skipped' directly"
// rule cannot drift between them (a disabled install must not accrue pending churn).
export function queueExerciseEnrichment(id: number): "pending" | "skipped" {
  const status = getSettings().enrich_enabled ? "pending" : "skipped";
  setExerciseEnrichStatus(id, status);
  if (status === "pending") {
    // enrich.ts imports repo.ts, so import lazily to avoid a module-eval cycle.
    import("../enrich.js").then((m) => m.enqueueEnrich("exercise", id)).catch(() => {});
  }
  return status;
}

// Create-or-update by name: new exercises get the given fields; existing ones
// only update fields that were explicitly provided.
//
// `opts.enrich` (set by the user-facing POST /api/exercises route, NOT by
// seed/plan-import which call findOrCreateExercise directly): when this call
// creates a genuinely-new exercise row, queue the background 'exercise'
// enrichment job (canonicalize + classify + how-to guide + good art). It never
// fires for an existing exercise or an alias/key resolution — only a real INSERT.
export function upsertExercise(
  input: { name: string; muscle_group?: string | null; mode?: string | null },
  opts: { enrich?: boolean } = {},
): any {
  const name = String(input.name ?? "").trim();
  if (!name) throw new Error("name required");
  // Canonicalize the supplied group before passing it through. Undefined (omitted) leaves
  // the stored group AND its source alone; only a supplied value is the person's.
  const mg = input.muscle_group !== undefined
    ? (input.muscle_group != null ? (canonicalGroup(input.muscle_group) ?? input.muscle_group) : null)
    : undefined;
  const patch = { muscle_group: mg, mode: input.mode ?? undefined };
  const existing = findExerciseExact(name);
  if (existing) return updateExercise(existing.id, patch);
  // findOrCreateExercise may still resolve to an EXISTING row (alias/key/clean-dupe
  // match) rather than inserting. AUTOINCREMENT ids are monotonic, so an id above
  // the pre-call max is the reliable "a new row was inserted" signal.
  const beforeMax = maxExerciseId();
  const row = findOrCreateExercise(name, input.muscle_group ?? undefined, undefined, input.mode ?? undefined);
  const created = !!row && Number(row.id) > beforeMax;
  if (created && opts.enrich) {
    queueExerciseEnrichment(Number(row.id));
    return getExercise(Number(row.id)); // re-read so enrichment_status rides along
  }
  if (created || !row) return row;
  // The spelling resolved onto a lift already stored ("DB Bicep Curl" is the stored
  // "Dumbbell Biceps Curl"): the supplied fields are an edit of THAT row, exactly as an
  // exact match's would be, and the receipt names the row written and the spelling given.
  return withResolvedFrom(updateExercise(Number(row.id), patch), name);
}

// The receipt of a write addressed by a name that is not the stored spelling: the row
// that was written, plus `resolved_from` — the spelling the caller sent — whenever it
// differs from the stored name by more than letter case. An exact (case-insensitive)
// hit carries nothing extra.
export function withResolvedFrom<T extends { name?: unknown } | null | undefined>(row: T, given: string): T {
  if (!row || typeof row !== "object") return row;
  const stored = String((row as any).name ?? "");
  const sent = String(given ?? "").trim();
  if (!sent || sent.toLowerCase() === stored.toLowerCase()) return row;
  return { ...(row as any), resolved_from: sent };
}

// Edit an existing exercise addressed BY NAME (MCP update_exercise). The target goes
// through the one resolver (findExercise), so "DB Bicep Curl" edits the stored
// "Dumbbell Biceps Curl" — and the receipt says so (`resolved_from`). The TARGET is never
// a rename: a `name` equal to the spelling the caller addressed the row by is that
// spelling echoed back, not a request to retitle the stored lift to it, and is dropped
// (`rename_ignored`). A genuine rename still goes through renameExercise via
// updateExercise. Null when the name resolves to nothing.
export function updateExerciseByName(
  target: string,
  patch: Parameters<typeof updateExercise>[1]
): any {
  const row = findExercise(String(target ?? "").trim());
  if (!row) return null;
  const sent = String(target ?? "").trim();
  const resolved = sent.toLowerCase() !== String(row.name).toLowerCase();
  const wanted = String(patch.name ?? "").trim();
  const echoed = resolved && !!wanted && normalizeExerciseName(wanted) === normalizeExerciseName(sent);
  const updated = updateExercise(Number(row.id), echoed ? { ...patch, name: undefined } : patch);
  const receipt = withResolvedFrom(updated, sent);
  return echoed && receipt ? { ...receipt, rename_ignored: wanted } : receipt;
}

// AUTOINCREMENT ids are monotonic, so an id above the pre-call max is the reliable
// "a new row was inserted" signal — findOrCreateExercise may instead resolve to an
// existing row via alias/key/clean-dupe. Exported for the log-a-set path, which asks
// the same question.
export function maxExerciseId(): number {
  return Number((db.prepare(`SELECT COALESCE(MAX(id), 0) AS m FROM exercises`).get() as any)?.m ?? 0);
}

// Background 'exercise' enrichment status machine (pending → in_progress →
// done/failed/skipped), mirroring the activity/food/health setters.
export function setExerciseEnrichStatus(id: number, status: string) {
  db.prepare(`UPDATE exercises SET enrichment_status = ? WHERE id = ?`).run(status, id);
  const row = getExercise(id);
  emitEnrichTransition("exercise", id, row); // wake any SSE watcher on this row
  return row;
}

// Whether an exercise's background enrichment is still running — the art route
// checks this to wait for the full job's pose-aware producer instead of firing
// a parallel exercise_art generate (the two share warmExerciseArt / inFlight).
export function exerciseArtPending(name: string): boolean {
  const row = db.prepare(`SELECT enrichment_status FROM exercises WHERE name = ? COLLATE NOCASE`).get(name) as any;
  const s = String(row?.enrichment_status ?? "");
  return s === "pending" || s === "in_progress";
}

// Logged-set + plan-item reference counts for an exercise (both keyed by
// exercise_id). Used to keep a background rename conservative — a movement the
// athlete has already logged/planned under a name is never silently renamed.
function exerciseReferenceCount(id: number): { logs: number; plan: number } {
  const logs = Number((db.prepare(`SELECT COUNT(*) AS c FROM logged_sets WHERE exercise_id = ?`).get(id) as any)?.c ?? 0);
  const plan = Number((db.prepare(`SELECT COUNT(*) AS c FROM plan_items WHERE exercise_id = ?`).get(id) as any)?.c ?? 0);
  return { logs, plan };
}

// Distinct days a lift was logged on — the "how well-trained" input the merge guard reads.
export function loggedDayCount(id: number): number {
  return Number(
    (
      db
        .prepare(
          `SELECT COUNT(DISTINCT s.date) AS c FROM logged_sets ls JOIN sessions s ON s.id = ls.session_id
            WHERE ls.exercise_id = ?`
        )
        .get(id) as any
    )?.c ?? 0
  );
}

// ---------- retitling ----------
// Three kinds of new name, three different laws:
//   casing      "Dead hang" → "Dead Hang"           deterministic, lands everywhere, no question asked
//   respelling  "Seated Leg Press - Machine" → "Seated Leg Press"   the same lift; an agent may land it
//   rewording   "Squat" → "Back Squat"              the same lift in other words; a PERSON decides
//   unrelated   "Abs Crunch Rope Pull Overhead" → "Cable Crunch"    no structural tie: two lifts
// A person's rename always lands (or folds into the row that already carries the
// name). An agent's goes through the identity guard: a rewording (the same key, or one
// name's tokens inside the other's) is PARKED on `suggested_name` — pull-only
// housekeeping on the lift's own detail sheet and the Tidy list, never a card or a
// count — and an unrelated proposal changes nothing and records nothing. The logged
// numbers never move and the id is stable; a rename is display text plus an alias so
// the old spelling keeps resolving.

// The casing the canon would give a stored name when that is the ONLY difference.
function casingRetitleFor(name: string): string | null {
  const clean = cleanExerciseName(name);
  if (!clean || clean === name) return null;
  return normalizeExerciseName(clean) === normalizeExerciseName(name) ? clean : null;
}

// The by-name references a retitle carries along. NOCASE lookups already match; this
// keeps what the athlete READS consistent (an anchor lift, a skipped movement).
function repointNameReferences(from: string, into: string): void {
  db.prepare(`UPDATE strength_objectives SET exercise = ? WHERE exercise = ? COLLATE NOCASE`).run(into, from);
  db.prepare(`UPDATE OR IGNORE session_skips SET exercise = ? WHERE exercise = ? COLLATE NOCASE`).run(into, from);
  db.prepare(`UPDATE exercise_aliases SET canonical = ? WHERE canonical = ? COLLATE NOCASE`).run(into, from);
}

function retitleCasing(row: any): any {
  if (!row) return row;
  const from = String(row.name ?? "");
  const into = casingRetitleFor(from);
  if (!into) return row;
  db.prepare(`UPDATE exercises SET name = ? WHERE id = ?`).run(into, row.id);
  repointNameReferences(from, into);
  return getExercise(Number(row.id));
}

// Every stored name whose casing the canon would change — read-only.
export function planExerciseRetitles(): Array<{ id: number; from: string; into: string }> {
  const out: Array<{ id: number; from: string; into: string }> = [];
  for (const row of db.prepare(`SELECT id, name FROM exercises ORDER BY id`).all() as any[]) {
    const into = casingRetitleFor(String(row.name));
    if (into) out.push({ id: Number(row.id), from: String(row.name), into });
  }
  return out;
}

// Land every casing retitle. Runs at boot, inside the dedupe pass and at the top of
// Tidy; idempotent and cheap, so a legacy "Dead hang" never sits until someone notices.
export function normalizeExerciseTitles(): { retitled: Array<{ id: number; from: string; into: string }> } {
  const retitled = planExerciseRetitles();
  for (const r of retitled) {
    db.prepare(`UPDATE exercises SET name = ? WHERE id = ?`).run(r.into, r.id);
    repointNameReferences(r.from, r.into);
  }
  return { retitled };
}

// Is `into` the same lift as the stored row, spelled differently? The Garmin identity
// test (same tokens, same implements, same variation words) OR a station word only —
// the one relaxation the write chokepoint already forgives, held to the same merge
// guards (mode, assisted, variation tokens) so incline can never fold onto flat.
function sameLiftRespelling(row: any, into: string): boolean {
  const name = String(row.name);
  if (sameExerciseIdentity(name, into)) return true;
  const relaxed = implementRelaxedExerciseKey(name);
  if (!relaxed || relaxed !== implementRelaxedExerciseKey(into)) return false;
  const side = (n: string) => ({ name: n, group: row.muscle_group ?? null, mode: row.mode ?? null });
  return validateExerciseMergePlan(side(name), side(into)).ok;
}

// Is `into` STRUCTURALLY the same lift as the stored row — the same movement key, or one
// name's tokens inside the other's — once held to the merge guards (mode, assisted,
// variation tokens)? A pair that only shares a muscle group is not: that relation admits
// genuinely different movements. The only shape a parked `suggested_name` may take.
function structurallySameLift(row: any, into: string): boolean {
  const side = (n: string) => ({ name: n, group: row.muscle_group ?? null, mode: row.mode ?? null });
  const verdict = validateExerciseMergePlan(side(String(row.name)), side(into));
  return verdict.ok === true && verdict.relation !== "group-only";
}

/**
 * The parked name a person may be shown for this row, or null. A suggestion parked before
 * the structural rule (a group-only pair, a fresh row with no evidence) is a different
 * lift, not a question, so it is never surfaced.
 */
export function visibleSuggestedName(row: { name?: unknown; suggested_name?: unknown; muscle_group?: unknown; mode?: unknown }): string | null {
  const suggested = String(row?.suggested_name ?? "").trim();
  if (!suggested) return null;
  return structurallySameLift(row, suggested) ? suggested : null;
}

// Is `into` a LESS canonical spelling of the stored `name`? Either the alias table already
// maps `into` onto this name (the canonical side wins), or the two are the same lift once
// abbreviations are spelled out and `into` is the one that abbreviates ("DB" where the
// stored name says "Dumbbell").
function lessCanonicalSpelling(name: string, into: string): boolean {
  const alias = getExerciseAlias(into)?.canonical;
  if (alias && normalizeExerciseName(alias) === normalizeExerciseName(name)) return true;
  const abbreviates = (n: string) => normalizedExerciseKey(n) !== expandedExerciseKey(n);
  return expandedExerciseKey(into) === expandedExerciseKey(name) && abbreviates(into) && !abbreviates(name);
}

export type ExerciseRenameSource = "agent" | "person";
export interface ExerciseRenameResult {
  ok: boolean;
  // The row the name now lives on — a merge survivor's id when the proposal named an
  // existing row — and its current display name.
  id: number;
  name: string;
  outcome: "unchanged" | "retitled" | "renamed" | "merged" | "suggested" | "refused" | "rejected";
  reason?: string;
}

/** A person said these two rows are different lifts (one's declined name is the other). */
export function keptApart(a: any, b: any): boolean {
  const declined = (row: any, other: any) =>
    !!row?.refused_name && normalizeExerciseName(String(row.refused_name)) === normalizeExerciseName(String(other?.name ?? ""));
  return declined(a, b) || declined(b, a);
}

export function renameExercise(
  id: number,
  proposed: string,
  opts: { source: ExerciseRenameSource; remap?: boolean } = { source: "person" }
): ExerciseRenameResult {
  const cur = getExercise(id);
  if (!cur) return { ok: false, id, name: "", outcome: "rejected", reason: "not found" };
  const name = String(cur.name);
  const into = cleanExerciseName(String(proposed ?? "").trim());
  if (!into || isPlaceholderExerciseName(into)) {
    return { ok: false, id, name, outcome: "rejected", reason: "That is not a movement name." };
  }
  if (into === name) return { ok: true, id, name, outcome: "unchanged" };
  const fromNorm = normalizeExerciseName(name);
  const intoNorm = normalizeExerciseName(into);
  const byPerson = opts.source === "person";

  // 1. Casing or whitespace only: display text, no identity question to ask.
  if (intoNorm === fromNorm) {
    db.prepare(`UPDATE exercises SET name = ?, suggested_name = NULL WHERE id = ?`).run(into, id);
    repointNameReferences(name, into);
    return { ok: true, id, name: into, outcome: "retitled" };
  }

  // 2. The proposal already names another stored row: fold this one into it. The
  //    merge carries its own guards (a timed↔reps pair is refused) and moves every
  //    reference before it deletes.
  const resolved = resolveExerciseName(into);
  const other = resolved.exercise_id != null && resolved.exercise_id !== id ? getExercise(resolved.exercise_id) : null;
  if (other) {
    // An AGENT naming another stored lift is proposing a merge, and a merge deletes a row
    // for good: it is held to exactly the guards Tidy's merge list is (validateExerciseMergePlan
    // over the stored rows and their own history, then a structural relation). A pair the
    // guards refuse is rejected; one that only shares a muscle group is parked for a
    // person's yes, never folded on the agent's word. A person's rename folds as before.
    if (!byPerson) {
      if (keptApart(cur, other) || (cur.refused_name && normalizeExerciseName(String(cur.refused_name)) === intoNorm)) {
        return { ok: false, id, name, outcome: "refused", reason: "declined before" };
      }
      const verdict = validateExerciseMergePlan(
        { name, group: cur.muscle_group ?? null, mode: cur.mode ?? null, days: loggedDayCount(id) },
        {
          name: String(other.name),
          group: other.muscle_group ?? null,
          mode: other.mode ?? null,
          days: loggedDayCount(Number(other.id)),
        }
      );
      // Only STRUCTURAL evidence (the same key, or one name's tokens inside the other's)
      // folds on an agent's word — even for a row nothing references yet, because the
      // alias a fold writes sends every future log of that spelling into the other lift's
      // history ("Nordic Curl" into "Leg Curl"). Without it the two are simply two lifts:
      // a pair that merely shares a group, a fresh row with no group evidence either way,
      // or a pair the guards call different movements keeps its own name, and NOTHING is
      // recorded for the person to answer (no parked question, no alias).
      if (!verdict.ok) return { ok: false, id, name, outcome: "rejected", reason: verdict.reason ?? "merge refused" };
      if (!shouldAutoApplyMerge(verdict, "high")) {
        return { ok: true, id, name, outcome: "unchanged", reason: "two different lifts — the name stays as it is" };
      }
    }
    const merged = mergeExercises(name, String(other.name));
    if (!merged.ok) return { ok: false, id, name, outcome: "rejected", reason: merged.error ?? "merge refused" };
    setExerciseAlias(fromNorm, String(other.name), byPerson ? "person" : "agent");
    return { ok: true, id: Number(other.id), name: String(other.name), outcome: "merged" };
  }

  // 3. A genuinely new name. A person's word lands. An agent's must be the same lift
  //    respelled, or the row must be unreferenced (a freshly-added movement nobody has
  //    logged yet). A rewording of the SAME lift that changes the words the person typed
  //    (the same key, or one name's tokens inside the other's) is parked for their
  //    yes/no, unless they already said no to exactly this; a proposal with no structural
  //    tie to the name is a different lift, so the name stays and nothing is parked.
  if (!byPerson) {
    if (cur.refused_name && normalizeExerciseName(String(cur.refused_name)) === intoNorm) {
      return { ok: false, id, name, outcome: "refused", reason: "declined before" };
    }
    // A display name never gets LESS canonical on an agent's word: a proposal that is the
    // alias side of this row ("DB Bicep Curl" → "Dumbbell Biceps Curl" in exercise_aliases)
    // or an abbreviated spelling of the same name is a step backwards, not a cleanup.
    if (lessCanonicalSpelling(name, into)) {
      return { ok: true, id, name, outcome: "unchanged", reason: "already the fuller spelling" };
    }
    const refs = exerciseReferenceCount(id);
    const unreferenced = refs.logs === 0 && refs.plan === 0;
    if (!unreferenced && !sameLiftRespelling(cur, into)) {
      if (!structurallySameLift(cur, into)) {
        return { ok: true, id, name, outcome: "unchanged", reason: "a different lift — the name stays as it is" };
      }
      db.prepare(`UPDATE exercises SET suggested_name = ? WHERE id = ?`).run(into, id);
      return { ok: false, id, name, outcome: "suggested", reason: "rewords the name you gave it — waiting for a yes" };
    }
  }
  // The old name may have mapped to the wrong FIT enum; the clean one deserves a
  // fresh look. An agent caller applies its own shortlist pick first and re-scores
  // afterwards (remap:false); a person's rename re-scores here.
  db.prepare(
    `UPDATE exercises SET name = ?, suggested_name = NULL, refused_name = NULL,
            garmin_category = NULL, garmin_exercise = NULL, garmin_map_status = NULL WHERE id = ?`
  ).run(into, id);
  repointNameReferences(name, into);
  setExerciseAlias(fromNorm, into, byPerson ? "person" : "agent");
  // A group the deterministic read derived from the OLD name is re-read from the new one;
  // a person's or an agent's group is about the lift, not the spelling, and stays.
  if (cur.muscle_group_source === "classifier" || cur.muscle_group_source === "table") {
    const derived = deterministicGroupFor(into);
    if (derived && (derived.group !== cur.muscle_group || derived.source !== cur.muscle_group_source)) {
      writeMuscleGroup(id, derived.group, derived.source);
    }
  }
  if (opts.remap !== false) ensureGarminMapping(id);
  bumpTrainingDataVersion();
  return { ok: true, id, name: into, outcome: "renamed" };
}

// "Keep the name I have." Clears the parked suggestion and remembers it, so the next
// Tidy never asks the same question twice.
export function refuseSuggestedName(id: number): any {
  db.prepare(
    `UPDATE exercises SET refused_name = COALESCE(suggested_name, refused_name), suggested_name = NULL WHERE id = ?`
  ).run(id);
  return getExercise(id);
}

// Apply the background enrichment agent's classification to ONE exercise, safely.
// NEVER touches logged numbers. Returns the exercise's final id + name (which can
// change if it merged into / renamed to a cleaner canonical) so the caller warms
// the guide + art under the right name.
//
// Conservative, in order:
//   - canonical: if it names an EXISTING different movement → merge THIS into it
//     (repoints FKs by id, deletes the dup, records the alias). If it's a cleaner
//     name with no collision AND either this row is still unreferenced (a freshly-
//     added off-plan movement) OR the canonical is demonstrably the SAME lift
//     (sameExerciseIdentity — "DB Incline Press" → "Incline Dumbbell Press") →
//     rename by id + record the alias. Otherwise leave the name and just record the
//     alias so a future re-add resolves cleanly.
//   - muscle_group: fills an empty/"other" group, or corrects a classifier-sourced guess,
//     with a recognized value; never a person's group or an earlier agent/table answer.
//   - equipment: only fills an empty equipment tag.
//   - mode: only when there are no logged sets yet (mode drives logging shape).
//   - garmin_category/garmin_exercise: validated against the FIT catalog, fill-only.
//
// The rename rule is deliberately about IDENTITY, not references: a logged movement
// may be relabelled to a cleaner name for the same lift (the label is display text;
// the logged numbers never move, and the id is stable), but it is never renamed
// across a real implement/angle difference — that would silently turn one lift's
// history into another's. sameExerciseIdentity is the guard, and it fails closed.
export function applyExerciseEnrichment(
  id: number,
  fields: {
    canonical?: string | null;
    muscle_group?: string | null;
    mode?: string | null;
    equipment?: string | null;
    garmin_category?: string | null;
    garmin_exercise?: string | null;
    per_side?: boolean | null;
  },
): { id: number; name: string } {
  const cur = getExercise(id);
  if (!cur) return { id, name: "" };
  let workingId = id;
  let name = String(cur.name);

  // The ONE rename chokepoint decides: casing lands, a same-lift respelling lands, a
  // rewording of the same lift is parked for the person's yes/no, and a proposal with no
  // structural tie leaves the name as it is (two lifts, nothing to answer). The
  // FIT re-score is deferred to the end of this function so the agent's own
  // shortlist pick, applied below, wins over the deterministic floor.
  const proposed = String(fields.canonical ?? "").trim();
  if (proposed) {
    const renamed = renameExercise(id, proposed, { source: "agent", remap: false });
    if (renamed.ok && renamed.outcome !== "unchanged") {
      workingId = renamed.id;
      name = renamed.name;
    }
  }

  const ex = getExercise(workingId);
  if (!ex) return { id: workingId, name };

  // Fills an empty group and corrects the classifier's guess; a person's, a unanimous
  // table's or an earlier agent answer stands (agentMayWriteGroup).
  applyAgentMuscleGroup(workingId, fields.muscle_group);

  const equip = String(fields.equipment ?? "").trim().slice(0, 60);
  if (equip && !String(ex.equipment ?? "").trim()) {
    db.prepare(`UPDATE exercises SET equipment = ? WHERE id = ?`).run(equip, workingId);
  }

  const mode = validMode(fields.mode ?? undefined);
  if (mode && mode !== ex.mode && exerciseReferenceCount(workingId).logs === 0) {
    db.prepare(`UPDATE exercises SET mode = ? WHERE id = ?`).run(mode, workingId);
  }

  // One side at a time is a fact about the movement, filled once (never over a value
  // a person or an earlier pass already stated). Only a YES persists: a stored value
  // outranks the name read, so an agent's `false` would silently un-side a drill the
  // name already reads as one-sided ("World's Greatest Stretch"), and a `false` the
  // name read agrees with adds nothing but a pin against a later correction.
  if (fields.per_side === true && ex.per_side == null) {
    db.prepare(`UPDATE exercises SET per_side = 1 WHERE id = ?`).run(workingId);
  }

  // The agent's FIT mapping, held to the catalog's own enum. An invented category
  // or sub-exercise is dropped outright (Garmin would 400 the whole PUT), and an
  // already-mapped pair is never replaced by an empty or invalid one — the
  // deterministic floor stands until something strictly better validates.
  const proposedCategory = String(fields.garmin_category ?? "").trim().toUpperCase();
  const proposedExercise = String(fields.garmin_exercise ?? "").trim().toUpperCase() || null;
  if (proposedCategory) {
    const ref = { category: proposedCategory, exercise: proposedExercise };
    const alreadyMapped = String(ex.garmin_map_status ?? "") === "mapped" && !!String(ex.garmin_category ?? "").trim();
    if (!alreadyMapped && isValidGarminRef(ref)) {
      db.prepare(
        `UPDATE exercises SET garmin_category = ?, garmin_exercise = ?, garmin_map_status = 'mapped' WHERE id = ?`
      ).run(ref.category, ref.exercise, workingId);
    }
  }

  // ensureGarminMapping early-returns once a row is already 'mapped' OR 'unmapped'
  // (that memoized 'unmapped' is deliberate — never re-score a row we already
  // scored and rejected). So this call only actually re-scores after the RENAME
  // path above has cleared garmin_map_status to null; a group/equipment fill
  // never touches the status and this is a no-op for it, same as a mapped row.
  ensureGarminMapping(workingId);

  return { id: workingId, name };
}

// Backfill / normalize muscle_group for ALL existing exercises. Idempotent:
// exercises already on a canonical group are skipped.
//   - null group  → classify by name via the KB
//   - legacy value (legs, posterior, abs, grip, …) → canonical taxonomy value
// Returns a count of changed rows + a change log (name, from, into).
export function reconcileExerciseGroups(): {
  updated: number;
  changes: Array<{ name: string; from: string | null; into: string }>;
} {
  const rows = db.prepare("SELECT id, name, muscle_group, muscle_group_source FROM exercises").all() as Array<{
    id: number;
    name: string;
    muscle_group: string | null;
    muscle_group_source: string | null;
  }>;
  const changes: Array<{ name: string; from: string | null; into: string }> = [];
  for (const ex of rows) {
    const resolved = resolveGroup(ex.name, ex.muscle_group);
    if (!resolved || resolved === ex.muscle_group) continue;
    const folded = canonicalGroup(ex.muscle_group ?? null);
    // A legacy spelling folded onto the taxonomy ("legs" → "quads") is the same choice,
    // so it keeps its source. A FILL replaces what was there, which a person's value
    // (even an empty or unreadable one) never is.
    if (folded) {
      db.prepare("UPDATE exercises SET muscle_group = ? WHERE id = ?").run(folded, ex.id);
      changes.push({ name: ex.name, from: ex.muscle_group, into: folded });
      continue;
    }
    if (ex.muscle_group_source === "user") continue;
    const derived = deterministicGroupFor(ex.name);
    if (!derived) continue;
    db.prepare("UPDATE exercises SET muscle_group = ?, muscle_group_source = ? WHERE id = ?").run(derived.group, derived.source, ex.id);
    changes.push({ name: ex.name, from: ex.muscle_group, into: derived.group });
  }
  return { updated: changes.length, changes };
}

// Distinct exercise names that carry signal — those with logged sets OR that sit in
// a plan — with their muscle_group, mode, logged-set + distinct-logged-day counts,
// last-used date, and whether they're in the plan. The input the agentic exercise
// reconciler clusters (mirrors repo.distinctMarkerNames' shape) — the day count +
// last-used + in-plan give the agent (and the deterministic survivor pick) the usage
// context to judge which of two names is the real, well-trained lift. Null-safe.
export function distinctExerciseNames(): Array<{
  name: string;
  group: string | null;
  mode: string | null;
  sets: number;
  days: number;
  last_used: string | null;
  in_plan: boolean;
}> {
  try {
    return (
      db
        .prepare(
          `SELECT e.name AS name,
                  e.muscle_group AS group_,
                  e.mode AS mode,
                  COUNT(ls.id) AS sets,
                  COUNT(DISTINCT s.date) AS days,
                  MAX(s.date) AS last_used,
                  EXISTS (SELECT 1 FROM plan_items p WHERE p.exercise_id = e.id) AS in_plan
             FROM exercises e
             LEFT JOIN logged_sets ls ON ls.exercise_id = e.id
             LEFT JOIN sessions s ON s.id = ls.session_id
            WHERE EXISTS (SELECT 1 FROM logged_sets s2 WHERE s2.exercise_id = e.id)
               OR EXISTS (SELECT 1 FROM plan_items p2 WHERE p2.exercise_id = e.id)
            GROUP BY e.id
            ORDER BY e.name`
        )
        .all() as any[]
    ).map((r) => ({
      name: String(r.name),
      group: r.group_ != null ? String(r.group_) : null,
      mode: r.mode != null ? String(r.mode) : null,
      sets: Number(r.sets) || 0,
      days: Number(r.days) || 0,
      last_used: r.last_used != null ? String(r.last_used) : null,
      in_plan: !!Number(r.in_plan),
    }));
  } catch {
    return [];
  }
}

// The strength re-test cadence row is keyed by a lift slug, not a FK
// (training-milestones.ts writes `training:strength:${slug(name)}`). Mirror that slug
// so a merge can follow the cadence to the survivor instead of orphaning a stale
// "<from> re-test" in the forward timeline. Kept in lockstep with that module's slug.
function strengthSignalKey(name: string): string {
  const slug = normalizedExerciseKey(name || "benchmark").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "benchmark";
  return `training:strength:${slug}`;
}

// A movement key in the exact shape movement_tolerance_observations persists it. The
// symptom lifecycle (repo/training-symptoms.ts) writes `exercise:<id>` once a reported
// movement resolves to a catalog row and `movement:<name-slug>` when it does not, and
// BOTH spellings are read back — by the pain traffic light (repo/pain-band.ts) and by
// the swap-pool risk read (repo/movement-risk.ts). Mirrored here so a merge can follow
// the evidence; kept in lockstep with those three modules.
function toleranceMovementSlug(name: string): string {
  return `movement:${String(name).trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}`;
}

interface MergeSide {
  id: number;
  name: string;
}

/**
 * A merged lift and its survivor on the SAME plan day are one slot, not two.
 *
 * plan_items carries no unique index on (plan_day_id, exercise_id) — nothing stops one
 * exercise appearing twice on a day — so re-pointing a day that already prescribed the
 * survivor leaves the athlete two cards for one movement, indistinguishable in the Plan
 * editor and counted twice by every volume read.
 *
 * THE SURVIVOR'S OWN ITEM IS KEPT: it is the row the day already reads from, so its
 * position, superset pairing and note stay exactly as programmed, and the re-pointed
 * duplicate is dropped. The only thing the duplicate hands over is a prescription the
 * survivor is MISSING — `target_weight` and `target_seconds` are carried only where the
 * survivor's is NULL, so a real prescription is never overwritten and never lost when
 * the survivor had none. `sets` is NOT NULL in the schema, so it always holds a value
 * and therefore never carries. Where the survivor holds several items on that day the
 * earliest (lowest position) wins. Dropping a row leaves a gap in `position`, which is
 * read ORDER BY only and never as a dense sequence.
 */
function foldPlanDayDuplicates(from: MergeSide, into: MergeSide): number {
  const duplicates = db
    .prepare(
      `SELECT f.id AS from_id, f.target_weight AS from_weight, f.target_seconds AS from_seconds,
              (SELECT s.id FROM plan_items s
                WHERE s.plan_day_id = f.plan_day_id AND s.exercise_id = ?
                ORDER BY s.position, s.id LIMIT 1) AS keep_id
         FROM plan_items f
        WHERE f.exercise_id = ?
        ORDER BY f.id`
    )
    .all(into.id, from.id) as Array<{
    from_id: number;
    from_weight: number | null;
    from_seconds: number | null;
    keep_id: number | null;
  }>;
  let dropped = 0;
  for (const row of duplicates) {
    if (row.keep_id == null) continue; // that day only ever prescribed the merged lift
    db.prepare(
      `UPDATE plan_items
          SET target_weight = COALESCE(target_weight, ?), target_seconds = COALESCE(target_seconds, ?)
        WHERE id = ?`
    ).run(row.from_weight, row.from_seconds, Number(row.keep_id));
    db.prepare("DELETE FROM plan_items WHERE id = ?").run(Number(row.from_id));
    dropped += 1;
  }
  return dropped;
}

/**
 * Carry a symptom watch's movement evidence onto the survivor.
 *
 * movement_tolerance_observations names the lift THREE ways at once: the FK
 * `exercise_id`, the `movement_key` it is actually READ by, and the display
 * `movement_name`. None of them cascades — the FK is ON DELETE SET NULL — so deleting
 * the merged row used to leave the observation holding `exercise:<a deleted id>` while
 * every reader asks for the survivor's id or the survivor's name slug. The rows stayed
 * in the table and went invisible: a movement the athlete had reported PAINFUL read
 * clear on the traffic light and walked back into the swap pool.
 *
 * Both unique exposure indexes key on (event, session, movement_key, day, outcome,
 * epoch), so a re-point can land on a row the survivor already owns. THE SURVIVOR'S ROW
 * IS KEPT, and the loser's STRENGTH is folded into it first: `evidence='stated'`
 * outranks `'inferred'` (the athlete said it, vs. we read it off a logged set) and
 * `relevant=1` outranks 0 — in both directions the weaker value is the one that would
 * quietly drop evidence. Only then is the duplicate deleted, so nothing the two rows
 * disagreed about is lost.
 *
 * Deliberately NOT best-effort: an exposure that goes missing here is the merge
 * silently un-reporting pain, so a failure must roll the whole merge back.
 */
function repointMovementToleranceOnMerge(from: MergeSide, into: MergeSide): { moved: number; folded: number } {
  const fromExerciseKey = `exercise:${from.id}`;
  const intoExerciseKey = `exercise:${into.id}`;
  const fromSlug = toleranceMovementSlug(from.name);
  const intoSlug = toleranceMovementSlug(into.name);
  const rows = db
    .prepare(
      `SELECT id, symptom_event_id, session_id, movement_key, observed_on, outcome, evidence, relevant, evidence_epoch
         FROM movement_tolerance_observations
        WHERE movement_key IN (?, ?) OR exercise_id = ?
        ORDER BY id`
    )
    .all(fromExerciseKey, fromSlug, from.id) as Array<{
    id: number;
    symptom_event_id: number;
    session_id: number | null;
    movement_key: string;
    observed_on: string;
    outcome: string;
    evidence: string;
    relevant: number;
    evidence_epoch: number;
  }>;
  // The twin is looked up against LIVE state on every row, so two loser rows that
  // collapse onto the same survivor key fold into each other correctly too.
  const twin = db.prepare(
    `SELECT id, evidence, relevant FROM movement_tolerance_observations
      WHERE symptom_event_id = ? AND IFNULL(session_id, -1) = IFNULL(?, -1) AND movement_key = ?
        AND observed_on = ? AND outcome = ? AND evidence_epoch = ? LIMIT 1`
  );
  let moved = 0;
  let folded = 0;
  for (const row of rows) {
    const key = String(row.movement_key);
    const target = key === fromExerciseKey ? intoExerciseKey : key === fromSlug ? intoSlug : null;
    if (target == null || target === key) {
      // A row this merge owns only through its FK, or one whose key spelling the merge
      // does not rename (both names slug the same). Only the dangling id needs fixing.
      db.prepare("UPDATE movement_tolerance_observations SET exercise_id = ? WHERE id = ?").run(into.id, Number(row.id));
      continue;
    }
    const existing = twin.get(
      Number(row.symptom_event_id),
      row.session_id == null ? null : Number(row.session_id),
      target,
      String(row.observed_on),
      String(row.outcome),
      Number(row.evidence_epoch)
    ) as { id: number; evidence: string; relevant: number } | undefined;
    if (existing) {
      const evidence = String(row.evidence) === "stated" || String(existing.evidence) === "stated" ? "stated" : "inferred";
      const relevant = Number(row.relevant) === 1 || Number(existing.relevant) === 1 ? 1 : 0;
      db.prepare(
        "UPDATE movement_tolerance_observations SET exercise_id = ?, movement_name = ?, evidence = ?, relevant = ? WHERE id = ?"
      ).run(into.id, into.name, evidence, relevant, Number(existing.id));
      db.prepare("DELETE FROM movement_tolerance_observations WHERE id = ?").run(Number(row.id));
      folded += 1;
      continue;
    }
    db.prepare(
      "UPDATE movement_tolerance_observations SET exercise_id = ?, movement_key = ?, movement_name = ? WHERE id = ?"
    ).run(into.id, target, into.name, Number(row.id));
    moved += 1;
  }
  return { moved, folded };
}

// Merge one exercise into another: the single write that de-duplicates a movement
// logged under two names. Re-points logged_sets + plan_items, carries the anchor-lift
// objective + learned aliases + one-session skips onto the survivor, records the
// from-name as an alias so it resolves to the survivor forever, remaps the strength
// re-test cadence, follows the instructional guide and its pending suggestion, moves
// the strength calibration anchor and the pain/tolerance evidence, then deletes the
// now-empty `from` row. Savepoint-wrapped so a mid-way failure leaves the split
// untouched. Guards: `into` must exist; `from` must exist (idempotent — ok:true with 0
// moves when already gone); refuses a timed↔reps merge (incompatible logging shapes).
// NEVER touches logged numbers — only which exercise a set/plan row belongs to.
// `objectives`/`aliases`/`session_skips`/`*_observations` are the non-FK references
// re-pointed; `moved_sets`/`moved_plan_items` the FK repoints, and
// `dropped_plan_items` the duplicate plan slots folded away.
//
// EVERY reference must move BEFORE the DELETE. Three of the tables below hold a NAME
// or a derived key rather than a foreign key, and the two that do hold one are
// ON DELETE SET NULL — so a reference left behind is not a crash, it is evidence that
// quietly stops existing. See the reference map in docs/ARCHITECTURE.md.
export function mergeExercises(
  fromName: string,
  intoName: string
): {
  ok: boolean;
  moved_sets: number;
  moved_plan_items: number;
  dropped_plan_items: number;
  objectives: number;
  aliases: number;
  session_skips: number;
  moved_observations: number;
  folded_observations: number;
  error?: string;
} {
  const empty = {
    moved_sets: 0,
    moved_plan_items: 0,
    dropped_plan_items: 0,
    objectives: 0,
    aliases: 0,
    session_skips: 0,
    moved_observations: 0,
    folded_observations: 0,
  };
  const into = findExerciseExact(intoName);
  if (!into) return { ok: false, ...empty, error: `target exercise "${intoName}" not found` };
  const from = findExerciseExact(fromName);
  if (!from) return { ok: true, ...empty }; // already gone — idempotent
  if (from.id === into.id) return { ok: true, ...empty }; // same exercise

  // A timed hold logs duration_sec; a reps lift logs weight/reps. They must never share
  // one series, so refuse the merge rather than silently corrupt the progression read.
  const fromMode = from.mode === "timed" ? "timed" : "reps";
  const intoMode = into.mode === "timed" ? "timed" : "reps";
  if (fromMode !== intoMode) {
    return { ok: false, ...empty, error: "cannot merge a timed movement with a reps movement" };
  }

  return withSqliteSavepoint("merge_exercises", () => {
    const moved_sets = Number(db.prepare("UPDATE logged_sets SET exercise_id = ? WHERE exercise_id = ?").run(into.id, from.id).changes);
    // Fold FIRST, re-point what is left: a day that already prescribes the survivor
    // must not end up holding the same movement twice.
    const dropped_plan_items = foldPlanDayDuplicates(from, into);
    const moved_plan_items = Number(db.prepare("UPDATE plan_items SET exercise_id = ? WHERE exercise_id = ?").run(into.id, from.id).changes);
    // The group-correction ledger follows the survivor (a cascade would erase the record of
    // what a merged-away lift's group was before a correction).
    db.prepare("UPDATE exercise_group_corrections SET exercise_id = ? WHERE exercise_id = ?").run(into.id, from.id);

    // strength_objectives references a lift by NAME + normalizedExerciseKey (resolved
    // at read time, not by FK) — repoint any row keyed on the from-lift so an active
    // anchor-lift journey follows the survivor instead of losing its exact-lift anchor.
    const intoKey = normalizedExerciseKey(into.name);
    const fromKey = normalizedExerciseKey(from.name);
    // Schema v98 holds ONE active objective per exercise_key. Merging two lifts that
    // BOTH carry a live anchor would land two active rows on the survivor's key and
    // throw UNIQUE mid-merge, 500-ing a merge that is otherwise perfectly legal. So
    // supersede first, mirroring setStrengthObjective's per-lift semantics: the NEWEST
    // active anchor across the two lifts survives, the rest become 'superseded'
    // history (never deleted, never rewritten).
    const contendingActive = db
      .prepare(
        `SELECT id FROM strength_objectives
          WHERE status = 'active' AND (exercise_key = ? OR exercise_key = ? OR exercise = ? COLLATE NOCASE)
          ORDER BY id DESC`
      )
      .all(fromKey, intoKey, from.name) as Array<{ id: number }>;
    if (contendingActive.length > 1) {
      for (const row of contendingActive.slice(1)) {
        db.prepare(
          `UPDATE strength_objectives
              SET status = 'superseded', superseded_at = datetime('now'), updated_at = datetime('now')
            WHERE id = ?`
        ).run(Number(row.id));
      }
    }
    const objectives = Number(
      db
        .prepare("UPDATE strength_objectives SET exercise = ?, exercise_key = ? WHERE exercise_key = ? OR exercise = ? COLLATE NOCASE")
        .run(into.name, intoKey, fromKey, from.name).changes
    );

    // Learned aliases that resolved TO the from-name now resolve to the survivor.
    const rewritten = Number(
      db.prepare("UPDATE exercise_aliases SET canonical = ? WHERE canonical = ? COLLATE NOCASE").run(into.name, from.name).changes
    );
    // One-session "not today" skips reference the exercise by name (COLLATE NOCASE,
    // UNIQUE(session_id, exercise)) — carry them over, ignoring a same-session dup.
    const session_skips = Number(
      db.prepare("UPDATE OR IGNORE session_skips SET exercise = ? WHERE exercise = ? COLLATE NOCASE").run(into.name, from.name).changes
    );

    // Follow the strength re-test cadence to the survivor. Best-effort: a schema-absent
    // DB, or a collision with the survivor's own row, must never fail the merge.
    try {
      const fromSig = strengthSignalKey(from.name);
      const intoSig = strengthSignalKey(into.name);
      if (fromSig !== intoSig) {
        db.prepare("UPDATE OR IGNORE attention_schedule SET signal_key = ? WHERE signal_key = ?").run(intoSig, fromSig);
        db.prepare("DELETE FROM attention_schedule WHERE signal_key = ?").run(fromSig);
      }
    } catch {
      /* the re-test cadence is a downstream consequence, not merge integrity */
    }

    // Carry the instructional guide across before the row disappears. The FK is
    // ON DELETE SET NULL, so skipping this would silently drop a matched guide
    // rather than crash — quieter, and wrong. The survivor's own guide wins.
    try {
      repointGuidesOnMerge(from.id, into.id);
      // An unlinked guide SUGGESTION names its candidate exercise in text
      // (getGuideSuggestionForExercise matches on that name, not on an id), so the
      // pending yes/no has to follow the survivor or it becomes unanswerable.
      db.prepare(
        "UPDATE exercise_guides SET match_candidate = ? WHERE exercise_id IS NULL AND match_candidate = ? COLLATE NOCASE"
      ).run(into.name, from.name);
    } catch {
      /* an optional, re-importable guide never fails a merge */
    }

    // The strength calibration anchor is keyed by normalizedExerciseKey — a NAME, not
    // an FK — so repo/calibration.ts reads `strength_topset` under the lift's key and a
    // merged-away name strands the est-1RM confirmation the lift was anchored on.
    // UPDATE OR IGNORE because (kind, target_key, ref_id) is UNIQUE wherever ref_id is
    // set: when the same session already anchored the survivor's key, the older row
    // keeps its stale key instead of being deleted. An anchor is never destroyed to
    // make a merge tidy.
    try {
      if (fromKey && intoKey && fromKey !== intoKey) {
        db.prepare(
          "UPDATE OR IGNORE calibration_events SET target_key = ? WHERE kind = 'strength_topset' AND target_key = ?"
        ).run(intoKey, fromKey);
      }
    } catch {
      /* the calibration ledger is a downstream consequence, not merge integrity */
    }

    // The pain/tolerance memory — three references, none of them cascading. This MUST
    // run before the DELETE: the FK is ON DELETE SET NULL, so afterwards the row's link
    // to the lift is gone and unrecoverable.
    const tolerance = repointMovementToleranceOnMerge(from, into);

    // The survivor keeps its own group. Only when it has none to keep (and no person
    // cleared it) does the merged row's group and its provenance come across, so the
    // moved sets never land on a lift that earns no volume.
    if (
      canonicalGroup(into.muscle_group ?? null) == null &&
      into.muscle_group_source !== "user" &&
      canonicalGroup(from.muscle_group ?? null) != null
    ) {
      db.prepare("UPDATE exercises SET muscle_group = ?, muscle_group_source = ? WHERE id = ?").run(
        from.muscle_group,
        from.muscle_group_source ?? "legacy",
        into.id
      );
    }

    // Remove the now-empty exercise row, then record the from-name → survivor alias so
    // a future log/plan of the old name self-aligns (findOrCreateExercise path (a)).
    // setExerciseAlias is an UPSERT, so only count it when it actually adds/changes a
    // mapping (an identical alias already present is not a new change — no off-by-one).
    db.prepare("DELETE FROM exercises WHERE id = ?").run(from.id);
    const priorAlias = getExerciseAlias(from.name);
    setExerciseAlias(from.name, into.name, "merge");
    const aliasRecorded = !priorAlias || priorAlias.canonical !== into.name ? 1 : 0;

    bumpTrainingDataVersion(); // the merged history re-grades lifts in program-state
    return {
      ok: true,
      moved_sets,
      moved_plan_items,
      dropped_plan_items,
      objectives,
      aliases: rewritten + aliasRecorded,
      session_skips,
      moved_observations: tolerance.moved,
      folded_observations: tolerance.folded,
    };
  });
}

export function updateExercise(
  id: number,
  patch: {
    mode?: string | null;
    muscle_group?: string | null;
    cues?: string | null;
    constraint_note?: string | null;
    // A PERSON's rename: lands as typed (cleaned), or folds into the row that already
    // carries that name. The identity guard is for an agent; a person's word is the law.
    name?: string | null;
    // "Keep the name I have": declines the parked suggestion and remembers the no.
    keep_name?: boolean;
    // What the log row asks for (repo/exercise-input.ts): a stated profile, or null to
    // return to the derived read. per_side likewise (true/false, null = from the name).
    input_profile?: string | null;
    per_side?: boolean | null;
  }
): any {
  const cur = getExercise(id);
  if (!cur) return null;
  if (patch.keep_name) refuseSuggestedName(id);
  const wanted = String(patch.name ?? "").trim();
  if (wanted) {
    const renamed = renameExercise(id, wanted, { source: "person" });
    if (!renamed.ok) throw new Error(renamed.reason ?? "rename refused");
    if (renamed.id !== id) return updateExercise(renamed.id, { ...patch, name: undefined, keep_name: undefined });
  }
  const sets: string[] = [];
  const vals: any[] = [];
  if (patch.mode !== undefined && patch.mode !== null) {
    const m = validMode(patch.mode);
    if (!m) throw new Error(`mode must be one of: ${EXERCISE_MODES.join(", ")}`);
    sets.push("mode = ?"); vals.push(m);
  }
  // This is a person's edit (REST/MCP/the exercise sheet): their group, even a cleared one,
  // is never overwritten by an agent or a deterministic pass. System writers use
  // writeMuscleGroup, never this.
  if (patch.muscle_group !== undefined) {
    sets.push("muscle_group = ?", "muscle_group_source = 'user'");
    vals.push(patch.muscle_group ?? null);
  }
  if (patch.cues !== undefined) { sets.push("cues = ?"); vals.push(patch.cues ?? null); }
  if (patch.constraint_note !== undefined) { sets.push("constraint_note = ?"); vals.push(patch.constraint_note ?? null); }
  if (patch.input_profile !== undefined) {
    const profile = patch.input_profile == null || patch.input_profile === "" ? null : validInputProfile(patch.input_profile);
    if (patch.input_profile != null && patch.input_profile !== "" && !profile) {
      throw new Error("input_profile must be one of: loaded, bodyweight, mobility");
    }
    sets.push("input_profile = ?"); vals.push(profile);
  }
  if (patch.per_side !== undefined) {
    sets.push("per_side = ?"); vals.push(patch.per_side == null ? null : patch.per_side ? 1 : 0);
  }
  if (sets.length) {
    vals.push(id);
    db.prepare(`UPDATE exercises SET ${sets.join(", ")} WHERE id = ?`).run(...vals);
    bumpTrainingDataVersion(); // mode/muscle_group change re-grades lifts in program-state
  }
  return getExercise(id);
}

// Delete an exercise by name. Refuses (200 + ok:false) when it's still referenced
// by a plan day or any logged set — neither table cascades, so a blind DELETE would
// orphan a foreign key. The caller surfaces the reason and offers the safe path
// (remove it from the plan / delete the logged sets first). A clean delete returns
// ok:true so the UI can drop the row.
export function deleteExercise(name: string) {
  const ex = findExerciseExact(name);
  if (!ex) return { ok: false, deleted: 0, error: "not found", exercise: name };
  const inPlan = (db.prepare(`SELECT COUNT(*) AS c FROM plan_items WHERE exercise_id = ?`).get(ex.id) as any)?.c ?? 0;
  const inLogs = (db.prepare(`SELECT COUNT(*) AS c FROM logged_sets WHERE exercise_id = ?`).get(ex.id) as any)?.c ?? 0;
  if (inPlan > 0 || inLogs > 0) {
    return {
      ok: false, deleted: 0, exercise: name, plan_count: inPlan, log_count: inLogs,
      error: inLogs > 0
        ? "It still has logged sets — delete those first."
        : "It's still in your plan — remove it from the plan first.",
    };
  }
  const changes = db.prepare(`DELETE FROM exercises WHERE id = ?`).run(ex.id).changes;
  return { ok: changes > 0, deleted: changes, exercise: name };
}

// The athlete's actual recent WORKING weight for a lift — the heaviest load they
// genuinely worked at across the last few sessions: each session's working load
// (`sessionWorkingLoad`, working-load.ts — the heaviest load at which a set reached the
// rep floor, never a lighter set taken for more reps and never an under-floor feeler), then the
// heaviest of those. This is "what you're really lifting", which the progression
// engine grounds in so a stale plan target can't strand a lift below reality (the bug:
// plan says 27 lb, you log 45–50 every week, the engine kept prescribing 27). Robust to
// a single light day (it reads the hardest of several sessions). null when no loaded
// history. Encoding preserved: negative = assist (closer to 0 = harder), 0/bodyweight
// is excluded (load progression doesn't apply). sessionsBack defaults to 3. `repLow` is
// the rep floor a working set must reach when the caller knows the prescription's range
// (the progression engine passes it, so its base load and its top-set read agree);
// without one the floor is MIN_WORKING_REPS.
export function recentWorkingWeight(
  name: string,
  sessionsBack = 3,
  beforeExclusive?: string,
  repLow?: number | null
): number | null {
  const floor = repLow != null && Number(repLow) > 0 ? Number(repLow) : null;
  const key = memoKey([name, sessionsBack, beforeExclusive, floor]);
  if (key == null) return recentWorkingWeightRead(name, sessionsBack, beforeExclusive, floor);
  return requestMemo(
    `recent_working_weight:${key}`,
    () => recentWorkingWeightRead(name, sessionsBack, beforeExclusive, floor),
    copyFlat
  );
}

// The last `count` days this lift was really tested on: work we made lighter
// (lift-comparability.ts) says nothing about what they can lift, so it never fills the
// window. When all of it was lighter, it is all there is.
const EASED_LOOKBACK = 40;
function speakingDates(sessions: Array<{ id: number; d: string }>, name: string, count: number): string[] {
  const full = new Set<string>();
  for (const row of sessions) {
    if (full.size >= count) break;
    if (!exposureCounts(row.id, name)) continue;
    full.add(String(row.d));
    if (fellShortOfStepBack(row.id, name)) break; // the lighter load is where they are now
  }
  return full.size ? [...full] : [...new Set(sessions.map((row) => String(row.d)))].slice(0, count);
}

function recentWorkingWeightRead(
  name: string,
  sessionsBack: number,
  beforeExclusive: string | undefined,
  repLow: number | null
): number | null {
  // Alias-aware: "Incline DB Press" and "Incline Dumbbell Press" are one series —
  // and a bodyweight-ladder row that REPLACED another ("Assisted Pull-Up" rotated out
  // for "Neutral-Grip Pull-Up") reads the rung history it inherited
  // (progressionLineageIds; a loaded lift's lineage is only its own row).
  const ids = progressionLineageIds(name);
  if (!ids.length) return null;
  const inIds = ids.map(() => "?").join(",");
  const cutoff = String(beforeExclusive ?? "").slice(0, 10);
  const dated = /^\d{4}-\d{2}-\d{2}$/.test(cutoff);
  const sessions = db.prepare(
    `SELECT DISTINCT s.id AS id, s.date AS d FROM logged_sets ls JOIN sessions s ON s.id = ls.session_id
      WHERE ls.exercise_id IN (${inIds}) AND ls.weight IS NOT NULL AND ls.weight != 0 ${dated ? "AND s.date < ?" : ""}
      ORDER BY s.date DESC, s.id DESC LIMIT ?`
  ).all(...ids, ...(dated ? [cutoff] : []), Math.max(sessionsBack, 1) + EASED_LOOKBACK) as Array<{ id: number; d: string }>;
  const dates = speakingDates(sessions, name, sessionsBack);
  if (!dates.length) return null;
  let best: number | null = null;
  for (const d of dates) {
    const sets = db.prepare(
      `SELECT ls.weight AS weight, ls.reps AS reps, ls.duration_sec AS duration_sec
         FROM logged_sets ls JOIN sessions s ON s.id = ls.session_id
        WHERE ls.exercise_id IN (${inIds}) AND s.date = ? AND ls.weight IS NOT NULL AND ls.weight != 0`
    ).all(...ids, d) as any[];
    // The session's working load. Loaded rep work (w>0) reads the ONE working-load rule
    // (working-load.ts): the heaviest load carrying real working sets — never a lighter
    // set taken for more reps, never an under-floor feeler. Everything else keeps its
    // long-standing pick: assisted (w<0) is scored on `(w, reps)` so less assist (closer
    // to 0) AND more reps both rank higher (the Epley multiply would rank FEWER reps
    // higher on a negative weight), and a load logged with no reps (a loaded carry or
    // hold) reads as its weight.
    let topW: number | null = sessionWorkingLoad(sets, repLow);
    if (topW == null) {
      let bestScore = -Infinity;
      for (const s of sets) {
        const w = Number(s.weight);
        const reps = Number(s.reps) || 0;
        const score = w < 0 ? w + reps / 30 : w * (1 + reps / 30);
        if (score > bestScore) { bestScore = score; topW = w; }
      }
    }
    // "Harder" is the larger signed value in both regimes (loaded + and assist −),
    // so a plain max picks the hardest working load they've actually handled.
    if (topW != null && (best == null || topW > best)) best = topW;
  }
  return best;
}

// How many of the lift's last `sessionsBack` sessions carried at least `minSets`
// UNASSISTED working sets — bodyweight (null/0 weight) or added load — at or above
// `repFloor` reps. recentWorkingWeight cannot say this: it reads only non-zero loads,
// so on an assisted-history lift a session of bodyweight tens is invisible to it and
// the last assisted set wins. This is the evidence the assist is no longer needed.
// Reads the same lineage recentWorkingWeight does. 0 when nothing is logged.
export function unassistedProvenSessions(
  name: string,
  repFloor: number,
  sessionsBack = 3,
  minSets = 2
): number {
  if (!(repFloor > 0)) return 0;
  const ids = progressionLineageIds(name);
  if (!ids.length) return 0;
  const inIds = ids.map(() => "?").join(",");
  try {
    const sessions = db
      .prepare(
        `SELECT DISTINCT s.id AS id, s.date AS d FROM logged_sets ls JOIN sessions s ON s.id = ls.session_id
          WHERE ls.exercise_id IN (${inIds}) AND ls.reps IS NOT NULL
          ORDER BY s.date DESC, s.id DESC LIMIT ?`
      )
      .all(...ids, sessionsBack) as any[];
    let proven = 0;
    for (const session of sessions) {
      const row = db
        .prepare(
          `SELECT COUNT(*) AS c FROM logged_sets ls
            WHERE ls.exercise_id IN (${inIds}) AND ls.session_id = ?
              AND (ls.weight IS NULL OR ls.weight >= 0) AND ls.reps >= ?`
        )
        .get(...ids, Number(session.id), repFloor) as any;
      if (Number(row?.c) >= minSets) proven += 1;
    }
    return proven;
  } catch {
    return 0;
  }
}

// The heaviest load the recent log supports for `repLow` reps: the best Epley
// estimate over the last `weeks`, inverted at that rep floor and floored to the
// 2.5 lb grid. Null when nothing loaded was logged in the window — no evidence is
// no ceiling. A target above this cannot be met "on every set as written", so a
// hold waiting for exactly that never clears.
export function achievableWorkingWeight(name: string, repLow: number, date: string, weeks = 6): number | null {
  if (!(repLow > 0)) return null;
  const ex = resolveExerciseName(name);
  if (ex.exercise_id == null) return null;
  const since = addDaysISO(String(date).slice(0, 10), -weeks * 7);
  if (!since) return null;
  // Lighter work we asked for caps the estimate, not the athlete: with nothing else in the
  // window there is no evidence of a ceiling.
  const rows = db
    .prepare(
      `SELECT s.id AS id, MAX(ls.weight * (1 + ls.reps / 30.0)) AS e1rm
         FROM logged_sets ls JOIN sessions s ON s.id = ls.session_id
        WHERE ls.exercise_id = ? AND s.date >= ? AND s.date <= ? AND ls.weight > 0 AND ls.reps > 0
        GROUP BY s.id ORDER BY e1rm DESC`
    )
    .all(ex.exercise_id, since, String(date).slice(0, 10)) as Array<{ id: number; e1rm: number }>;
  const spoken = rows.some((row) => exposureEasing(row.id, name) !== "eased");
  const e1rm = spoken ? Number(rows[0]?.e1rm) : 0;
  if (!(e1rm > 0)) return null;
  const load = Math.floor(e1rm / (1 + repLow / 30) / 2.5) * 2.5;
  return load > 0 ? load : null;
}

// Reps in reserve a logged rating may add to a set's Epley read. A rating is the
// athlete's own estimate, so a large one ("RIR 6") is trusted only this far.
const RESERVE_REPS_CAP = 3;

// What a reach needs to know about a lift before it asks for a heavier look: when it
// was last done at all (any set, loaded or not), and the best reserve-aware Epley
// estimate inside `windowDays` ending on `date`. Lineage-aware like
// recentWorkingWeight. null when the lift has no logged set on or before `date`.
export function recentLiftEvidence(
  name: string,
  date: string,
  windowDays: number
): { last_date: string; best_e1rm: number | null } | null {
  const ids = progressionLineageIds(name);
  if (!ids.length) return null;
  const inIds = ids.map(() => "?").join(",");
  const day = String(date).slice(0, 10);
  const last = db
    .prepare(
      `SELECT MAX(s.date) AS d FROM logged_sets ls JOIN sessions s ON s.id = ls.session_id
        WHERE ls.exercise_id IN (${inIds}) AND s.date <= ?`
    )
    .get(...ids, day) as { d: string | null } | undefined;
  if (!last?.d) return null;
  const since = addDaysISO(day, -windowDays);
  const best = since
    ? (db
        .prepare(
          `SELECT MAX(ls.weight * (1 + (ls.reps + MIN(COALESCE(ls.rir, 0), ?)) / 30.0)) AS e1rm
             FROM logged_sets ls JOIN sessions s ON s.id = ls.session_id
            WHERE ls.exercise_id IN (${inIds}) AND s.date >= ? AND s.date <= ? AND ls.weight > 0 AND ls.reps > 0`
        )
        .get(RESERVE_REPS_CAP, ...ids, since, day) as { e1rm: number | null } | undefined)
    : undefined;
  const e1rm = Number(best?.e1rm);
  return { last_date: String(last.d), best_e1rm: e1rm > 0 ? e1rm : null };
}

// True when the last few sessions of this lift were assisted or bodyweight
// (negative / 0 / null working weights) — the history recentWorkingWeight
// ignores because it only reads non-zero loaded sets. Empty history is false:
// a lift that has never been logged is not "genuinely bodyweight".
export function hasUnloadedWorkingHistory(name: string, sessionsBack = 3): boolean {
  const ex = resolveExerciseName(name);
  if (ex.exercise_id == null) return false;
  const exId = ex.exercise_id;
  const dates = (
    db
      .prepare(
        `SELECT DISTINCT s.date AS d FROM logged_sets ls JOIN sessions s ON s.id = ls.session_id
          WHERE ls.exercise_id = ?
          ORDER BY s.date DESC LIMIT ?`
      )
      .all(exId, sessionsBack) as any[]
  ).map((r) => r.d);
  if (!dates.length) return false;
  for (const d of dates) {
    const sets = db
      .prepare(
        `SELECT ls.weight AS weight FROM logged_sets ls JOIN sessions s ON s.id = ls.session_id
          WHERE ls.exercise_id = ? AND s.date = ?`
      )
      .all(exId, d) as any[];
    if (!sets.length) return false;
    const sessionUnloaded = sets.every((s) => {
      if (s.weight == null || s.weight === "") return true;
      const n = Number(s.weight);
      return Number.isFinite(n) && n <= 0;
    });
    if (!sessionUnloaded) return false;
  }
  return true;
}

// Timed-movement twin of recentWorkingWeight. It deliberately resolves the exact
// stored exercise row before reading history: a dead-hang duration is not a safe
// anchor for a different grip/variation merely because the names share a movement
// family. The hardest completed hold across the last few sessions is the trustworthy
// baseline used when an agent proposes a new timed prescription.
export function recentWorkingSeconds(name: string, sessionsBack = 3, beforeExclusive?: string): number | null {
  const key = memoKey([name, sessionsBack, beforeExclusive]);
  if (key == null) return recentWorkingSecondsRead(name, sessionsBack, beforeExclusive);
  return requestMemo(`recent_working_seconds:${key}`, () => recentWorkingSecondsRead(name, sessionsBack, beforeExclusive), copyFlat);
}

function recentWorkingSecondsRead(name: string, sessionsBack: number, beforeExclusive?: string): number | null {
  const ex = resolveExerciseName(name);
  if (ex.exercise_id == null) return null;
  const exId = ex.exercise_id;
  const cutoff = String(beforeExclusive ?? "").slice(0, 10);
  const dated = /^\d{4}-\d{2}-\d{2}$/.test(cutoff);
  const sessions = db.prepare(
    `SELECT DISTINCT s.id AS id, s.date AS d FROM logged_sets ls JOIN sessions s ON s.id = ls.session_id
      WHERE ls.exercise_id = ? AND ls.duration_sec IS NOT NULL AND ls.duration_sec > 0 ${dated ? "AND s.date < ?" : ""}
      ORDER BY s.date DESC, s.id DESC LIMIT ?`
  ).all(exId, ...(dated ? [cutoff] : []), Math.max(sessionsBack, 1) + EASED_LOOKBACK) as Array<{ id: number; d: string }>;
  const dates = speakingDates(sessions, name, sessionsBack);
  if (!dates.length) return null;
  const row = db.prepare(
    `SELECT MAX(ls.duration_sec) AS best_seconds FROM logged_sets ls JOIN sessions s ON s.id = ls.session_id
      WHERE ls.exercise_id = ? AND s.date IN (${dates.map(() => "?").join(",")})`
  ).get(exId, ...dates) as any;
  const value = Number(row?.best_seconds);
  return Number.isFinite(value) && value > 0 ? value : null;
}

// ---------- exercise guide ----------
export function getExerciseDetail(name: string) {
  const ex = findExercise(name);
  if (!ex) return { found: false, name };
  const recent = db
    .prepare(
      `SELECT s.date AS date, ls.weight, ls.reps, ls.rir, ls.duration_sec FROM logged_sets ls
       JOIN sessions s ON s.id = ls.session_id
       WHERE ls.exercise_id = ? ORDER BY s.date DESC, ls.id DESC LIMIT 8`
    )
    .all(ex.id);
  const appears = db
    .prepare(
      `SELECT pd.day_number, pd.name AS day_name, pi.sets, pi.rep_low, pi.rep_high, pi.target_weight, pi.note, pi.warmup_sets, pi.target_seconds
       FROM plan_items pi JOIN plan_days pd ON pd.id = pi.plan_day_id
       WHERE pi.exercise_id = ? ORDER BY pd.day_number`
    )
    .all(ex.id);
  // The instructional layer rides along on the detail the sheet already fetches —
  // one round-trip, and `null` (the ordinary state, before any import) simply means
  // the sheet renders without a "How to" section.
  const guide = getExerciseGuideByExerciseId(Number(ex.id));
  // And when nothing matched confidently, the parked candidate rides along too — the
  // sheet is the one place a human can answer the question the matcher could not.
  // Never both: a linked guide means there is nothing left to ask.
  const guide_suggestion = guide ? null : getGuideSuggestionForExercise(String(ex.name));
  // A parked name is housekeeping the person meets only here, on the lift itself — and
  // only one that rewords the same lift (visibleSuggestedName).
  return {
    found: true,
    ...ex,
    suggested_name: visibleSuggestedName(ex),
    progress: getProgress(ex.name),
    recent,
    appears,
    guide,
    guide_suggestion,
    // What an agent read of this lift (pattern, region, synergists) and whether it disagrees with
    // the curated tables. Pull-only: it informs nothing else and is null before the first read.
    profile: exerciseProfileRead(ex),
  };
}
