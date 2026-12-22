// The first conversation holds what they say about pregnancy or an eating disorder from its
// very first reply and starting food target on (repo/food-care.ts), whatever the model answers.
import "./_seed.js";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const REPLY = {
  about_me: "Wants to feel better.",
  profile: {
    sex: "female",
    age: 29,
    height_cm: 168,
    weight_lb: 140,
    goal_weight_lb: 125,
    goal_date: null,
    days_per_week: null,
  },
  goal: "lose",
  lifting: "no",
  lift_days: [],
  supplements: [],
  memories: [],
  context_events: [],
  movement_considerations: [],
  welcome_reply:
    "Good to meet you. We'll use a small deficit to lose the weight. I'll work from your food and how you sleep.",
  fuel_start: { target_kcal: 1500, protein_g: 140, why: "A modest deficit." },
};

function welcome(text) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cairn-foodcare-"));
  try {
    const file = path.join(dir, "reply.json");
    fs.writeFileSync(file, JSON.stringify(REPLY));
    const config = path.join(dir, "agents.json");
    fs.writeFileSync(
      config,
      JSON.stringify({ coach: { command: "sh", args: ["-c", `cat '${file}'`], input: "arg", env_required: [] } })
    );
    const url = (rel) => JSON.stringify(pathToFileURL(path.join(root, "dist", rel)).href);
    const script = `
      import * as repo from ${url("repo.js")};
      import * as ops from ${url("coachOps.js")};
      const r = await ops.welcomeCoach("coach", ${JSON.stringify(text)}, {});
      const goal = repo.computeGoalCheck();
      process.stdout.write("===RESULT===" + JSON.stringify({ r, tdee: goal.tdee ?? null, target: repo.getLatestNutritionTarget() }));
      process.exit(0);`;
    const res = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
      cwd: root,
      env: { ...process.env, AGENTS_CONFIG: config, DATA_DIR: dir, DB_PATH: path.join(dir, "cairn.db") },
      encoding: "utf8",
      timeout: 120_000,
    });
    assert.equal(res.status, 0, res.stderr);
    return JSON.parse(res.stdout.split("===RESULT===").at(-1));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test("welcome, pregnant: the starting target rests at maintenance and the reply says so once", () => {
  const { r, tdee, target } = welcome(
    "I'm 14 weeks pregnant. I don't lift. I'm 29, 168 cm, 140 lb and want to be 125."
  );
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.ok(target.target_kcal >= tdee, `${target.target_kcal} vs ${tdee}`);
  assert.doesNotMatch(target.note ?? "", /deficit/);
  assert.doesNotMatch(r.reply, /deficit/);
  assert.equal(r.reply.match(/food rests at maintenance/g)?.length, 1, r.reply);
});

test("welcome, a history of anorexia: no food number is set or promised", () => {
  const { r, target } = welcome("I have a history of anorexia. I don't lift. I'm 29, 168 cm, 140 lb.");
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(target, null);
  assert.equal(r.fuel, null);
  assert.doesNotMatch(r.reply, /deficit|food target (?:can|yet)|kcal/i);
  assert.match(r.reply, /I'm fine with food numbers/);
});
