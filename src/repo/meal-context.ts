import { db } from "../db.js";
import { listMemory } from "./memory.js";
import { getFoodNote, listFoodNotes } from "./nutrition.js";

// Older databases predate the food_estimate kind. Recognize their culinary vocabulary
// at read time so an upgrade does not rewrite anyone's observations.
const legacyFood = /\b(?:food\w*|meal\w*|eat(?:s|ing)?|lunch\w*|breakfast\w*|dinner\w*|snack\w*|allerg\w*|diet\w*|protein|calori\w*|kcal|vega?n?|vegetari\w*|supplement\w*|oil|cook\w*|restaurant\w*|caf[eé]|macro\w*|label\w*)\b/i;

type FoodMemory = {
  id: number;
  kind?: string | null;
  source?: string | null;
  content: string;
  superseded_by?: number | null;
};

export function captureMemories(context: FoodMemory[] = []) {
  const tagged = db.prepare(
    "SELECT id, kind, content FROM memory WHERE kind = 'food_estimate' AND superseded_by IS NULL ORDER BY id DESC LIMIT 12"
  ).all() as unknown as FoodMemory[];
  const base = context.length ? context.filter(row => row.superseded_by == null) : listMemory(500, { raw: true });
  const rows = Array.from(new Map([...base, ...tagged].map(row => [row.id, row])).values());
  return rows.filter(row => row.kind === "food_estimate" || (row.source !== "reaction-model" && legacyFood.test(row.content)))
    .sort((a, b) => Number(b.kind === "food_estimate") - Number(a.kind === "food_estimate") || b.id - a.id)
    .slice(0, 12).map(({ id, kind, content }) => ({ id, kind, content: String(content).slice(0, 300) }));
}

export function mealComposerContext() {
  const recent = db
    .prepare(`SELECT id, date, meal FROM food_notes WHERE created_at >= datetime('now','-3 hours') ORDER BY created_at DESC, id DESC LIMIT 1`)
    .get() as { id: number; date: string; meal: string } | undefined;
  const notes = listFoodNotes(150);
  const recentMeal = String(recent?.meal ?? "").trim().toLowerCase();
  const collectStaples = (rows: typeof notes) => {
    const ingredients = new Map<string, { item: string; amounts: Map<string, number>; count: number }>();
    for (const note of rows) {
      const seen = new Set<string>();
      for (const row of Array.isArray(note.parsed?.ingredients) ? note.parsed.ingredients : []) {
        const item = String(row?.item ?? "").trim();
        const amount = String(row?.amount ?? "").trim();
        const key = item.toLowerCase();
        if (!key || !amount || seen.has(key)) continue;
        seen.add(key);
        const entry = ingredients.get(key) ?? { item, amounts: new Map<string, number>(), count: 0 };
        entry.count++;
        entry.amounts.set(amount, (entry.amounts.get(amount) ?? 0) + 1);
        ingredients.set(key, entry);
      }
    }
    return [...ingredients.values()]
      .filter((i) => i.count >= 2)
      .sort((a, b) => b.count - a.count)
      .slice(0, 4)
      .map((i) => ({ item: i.item, amount: [...i.amounts].sort((a, b) => b[1] - a[1])[0]![0] }));
  };
  const sameMealNotes = recentMeal ? notes.filter((n) => String(n.meal ?? "").trim().toLowerCase() === recentMeal) : [];
  const sameMealStaples = sameMealNotes.length ? collectStaples(sameMealNotes) : [];
  const staples = sameMealStaples.length ? sameMealStaples : collectStaples(notes);
  return { recent: recent ?? null, staples, facts: captureMemories() };
}

export function attachedMealPrompt(id: number): string {
  const note = getFoodNote(id);
  if (!note) return "The attached meal was removed. Tell the person and do not change the food log.";
  const rows = Array.isArray(note.parsed?.ingredients) ? note.parsed.ingredients.slice(0, 60).map((r: any) =>
    ({ item: String(r?.item ?? "").slice(0,120), amount: String(r?.amount ?? "").slice(0,80) })) : [];
  return `The person attached this existing meal. Reply to their question or, when asked to amend it, use update_food_note on this exact id. Never log a second meal. Attached meal data: ${JSON.stringify({ id, date: note.date, meal: note.meal, summary: String(note.parsed?.summary ?? note.raw_output ?? "").slice(0,300), rows })}`;
}
