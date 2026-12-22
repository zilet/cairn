// Frozen snapshot of src/repo/lift-variant.ts's vocabulary as of 2026-12-22; migrations must
// not track live code. Do not "fix" a bug here: fix it in the live module and, if old rows
// need it, append a NEW migration.
//
// WHAT v141 BACKFILLS. The way the plan asked for a lift on the day its sets were logged: the
// card in force kept its items' notes, and a slot whose note stands since it was written
// speaks for the sets logged after that day. Only NULL rows are written, so a re-run touches
// nothing; a set neither can speak for stays NULL, the usual way.

import type { DatabaseSync } from "node:sqlite";
import { hasTable } from "../helpers.js";

const VOCABULARY: ReadonlyArray<{ token: string; words: string; pattern: RegExp }> = [
  { token: "beltless", words: "without a belt", pattern: /\bbeltless\b|\b(?:no|without a) belt\b/gi },
  {
    token: "box",
    words: "to a box",
    pattern: /\bbox squats?\b|\bto (?:a|the) (?:\w+[- ])?box\b/gi,
  },
  {
    token: "deficit",
    words: "from a deficit",
    pattern: /\b(?:from|off|on) a (?:small |\d[\w.-]*[- ]?(?:inch|in|cm)? ?)?deficit\b|\bdeficit (?:deadlifts?|lunges?|pulls?|push|split|reverse|rdl|romanian)\b/gi,
  },
  { token: "full-depth", words: "to full depth", pattern: /\bfull[- ]depth\b|\bass[- ]to[- ]grass\b|\batg\b/gi },
  {
    token: "paused",
    words: "paused",
    pattern: /(?<!rest[- ])\bpaused\b|(?<!rest[- ])\bpause\b(?! (?:if|when|between|before|after|the set|your|training|work|this|for (?:breath|a (?:few )?(?:breaths?|minutes?))))/gi,
  },
  {
    token: "pin",
    words: "from the pins",
    pattern: /\bpin (?:squats?|press(?:es)?|pulls?|bench)\b|\b(?:from|off) (?:the )?(?:safety )?pins\b/gi,
  },
  {
    token: "tempo",
    words: "at a slow tempo",
    pattern:
      /(?<!controlled |normal |same |smooth |steady |usual |easy |your )\btempo\b(?! runs?\b)|\b(?:\d+|two|three|four|five)[- ]?(?:s|sec|second)s? (?:lower(?:ing)?|eccentrics?|negatives?|descents?|down)\b|\bslow(?:er)? (?:lower(?:ing)?|eccentrics?|negatives?)\b/gi,
  },
];

const NEGATED = /\b(?:no|not|without|skip|skipping|drop|dropping|don'?t|do not|never|stop|instead of|rather than)(?: (?:a|an|the|any|to|use|do|doing|more))*[\s-]*$/i;

/** The sorted ways a note names; empty when it names none. */
function executionTokens(text: unknown): string[] {
  const words = String(text ?? "");
  if (!words) return [];
  const out: string[] = [];
  for (const { token, pattern } of VOCABULARY) {
    for (const hit of words.matchAll(pattern)) {
      if (NEGATED.test(words.slice(0, hit.index))) continue;
      out.push(token);
      break;
    }
  }
  return out;
}

/** The ways a note adds to a lift, without the ones its own name already says. */
function executionTokensFor(exercise: string, text: unknown): string[] {
  const tokens = executionTokens(text);
  if (!tokens.length) return tokens;
  const own = new Set(ownTokens(exercise));
  return tokens.filter((token) => !own.has(token));
}

function ownTokens(exercise: string): string[] {
  const own = executionTokens(exercise);
  if (/\bbox\b/i.test(exercise)) own.push("box");
  if (/\bpins?\b/i.test(exercise)) own.push("pin");
  if (/\bdeficit\b/i.test(exercise)) own.push("deficit");
  return own;
}

const wayOf = (exercise: string, note: unknown): string => [...new Set(executionTokensFor(exercise, note))].sort().join("+");

const hasColumns = (db: DatabaseSync, table: string, columns: string[]): boolean => {
  if (!hasTable(db, table)) return false;
  const have = new Set((db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map((c) => c.name));
  return columns.every((column) => have.has(column));
};

export function backfillSetVariants(db: DatabaseSync): void {
  if (!hasColumns(db, "logged_sets", ["session_id", "exercise_id", "variant_key"]) || !hasTable(db, "exercises")) return;
  const stamp = db.prepare(
    `UPDATE logged_sets SET variant_key = ? WHERE session_id = ? AND variant_key IS NULL
       AND exercise_id IN (SELECT id FROM exercises WHERE name = ? COLLATE NOCASE)`
  );
  if (hasColumns(db, "daily_session_compositions", ["session_id", "items_json", "status", "version"])) {
    const cards = db
      .prepare(
        `SELECT session_id, items_json FROM daily_session_compositions
          WHERE status = 'active' AND session_id IS NOT NULL AND items_json LIKE '%"note"%' ORDER BY version DESC, id DESC`
      )
      .all() as Array<{ session_id: number; items_json: string }>;
    const seen = new Set<number>();
    for (const card of cards) {
      if (seen.has(card.session_id)) continue;
      seen.add(card.session_id);
      let items: unknown;
      try {
        items = JSON.parse(card.items_json);
      } catch {
        continue;
      }
      for (const item of Array.isArray(items) ? items : []) {
        const exercise = String(item?.exercise ?? "");
        const way = exercise ? wayOf(exercise, item?.note) : "";
        if (way) stamp.run(way, card.session_id, exercise);
      }
    }
  }
  if (!hasColumns(db, "plan_items", ["exercise_id", "note", "prescribed_at"]) || !hasTable(db, "sessions")) return;
  const slots = db
    .prepare(
      `SELECT pi.exercise_id AS id, e.name AS name, pi.note AS note, pi.prescribed_at AS since
         FROM plan_items pi JOIN exercises e ON e.id = pi.exercise_id
        WHERE pi.note IS NOT NULL AND pi.prescribed_at IS NOT NULL ORDER BY pi.id`
    )
    .all() as Array<{ id: number; name: string; note: string; since: string }>;
  // A lift written two ways in one week is not guessed at.
  const ways = new Map<number, Set<string>>();
  for (const row of db.prepare(`SELECT pi.exercise_id AS id, e.name AS name, pi.note AS note FROM plan_items pi JOIN exercises e ON e.id = pi.exercise_id`).all() as Array<{ id: number; name: string; note: string | null }>)
    ways.set(row.id, (ways.get(row.id) ?? new Set()).add(wayOf(row.name, row.note)));
  for (const slot of slots) {
    const way = wayOf(slot.name, slot.note);
    if (!way || ways.get(slot.id)?.size !== 1) continue;
    db.prepare(
      `UPDATE logged_sets SET variant_key = ? WHERE exercise_id = ? AND variant_key IS NULL
         AND session_id IN (SELECT id FROM sessions WHERE date >= ?)`
    ).run(way, slot.id, slot.since);
  }
}
