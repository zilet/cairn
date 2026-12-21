// @ts-check
// ==== plan-exercise-names-client.js ====
{
  // Autocomplete for the plan editor's free-text exercise field — a <datalist> fed
  // from the exercise catalog. Free text still works (a genuinely new exercise is
  // legitimate); this just makes an existing one easy to find without retyping.
  // The read needs no other answer, so it starts with the screen's own reads and never
  // waits for the paint; the returned function fills the list once its <datalist> exists.
  function loadPlanExerciseNames(token: number): () => void {
    let rows: unknown;
    const paint = (): void => {
      if (rows === undefined || token !== pollToken || state.tab !== "plan") return;
      paintPlanExerciseNames(rows);
    };
    void cachedApi("/exercises", {
      key: "exercises:names",
      onUpgrade: (data, { changed }) => {
        if (!changed) return;
        rows = data;
        paint();
      },
    })
      .then((data) => {
        rows ??= data;
        paint();
      })
      .catch(() => {});
    return paint;
  }

  function paintPlanExerciseNames(rows: unknown): void {
    const list = $("#exerciseNames");
    if (!list) return;
    const names = (Array.isArray(rows) ? rows : [])
      .map((row) => (row && typeof row === "object" ? String((row as { name?: unknown }).name || "") : ""))
      .filter(Boolean);
    list.innerHTML = names.map((name) => `<option value="${escAttr(name)}">`).join("");
  }

  Object.assign(globalThis, { CairnPlanExerciseNames: { load: loadPlanExerciseNames } });
}
