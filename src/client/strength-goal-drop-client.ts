// @ts-check
// "Drop this goal" on the open strength-goal card, and its Undo.

type StrengthGoalDropDeps = Pick<ClientProgressProgramControllerDeps, "api" | "toast" | "invalidate">;

function strengthGoalDropButtonHtml(id: unknown): string {
  if (!id) return "";
  return `<div class="sjourney-foot"><button class="linkbtn-quiet" type="button" data-sjdrop="${escAttr(String(id))}">Drop this goal</button></div>`;
}

// The Undo is the same row back, as it was first set.
async function changeStrengthGoal(
  deps: StrengthGoalDropDeps,
  id: number,
  change: "drop" | "restore",
  reload: () => Promise<void>
): Promise<void> {
  const path = change === "drop" ? "/strength-objectives/drop" : "/strength-objectives/restore";
  let result: { changed?: boolean } | null = null;
  try {
    result = (await deps.api(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id }),
    })) as { changed?: boolean } | null;
  } catch {
    result = null;
  }
  if (!result?.changed) {
    deps.toast(change === "drop" ? "Couldn't drop that goal. Try again in a bit." : "Couldn't bring that goal back.");
    return;
  }
  (
    globalThis as { CairnWriteInvalidation?: { invalidateWrite(name: string): unknown } }
  ).CairnWriteInvalidation?.invalidateWrite("strength_goal");
  deps.invalidate("progress:program");
  if (change === "drop") {
    deps.toast("Goal dropped", {
      action: "Undo",
      onAction: () => void changeStrengthGoal(deps, id, "restore", reload),
    });
  } else deps.toast("Your goal is back");
  await reload();
}

function wireStrengthGoalDrop(slot: Element, deps: StrengthGoalDropDeps, reload: () => Promise<void>): void {
  const button = slot.querySelector<HTMLButtonElement>("[data-sjdrop]");
  button?.addEventListener("click", () => {
    if (button.disabled) return;
    button.disabled = true;
    void changeStrengthGoal(deps, Number(button.dataset.sjdrop), "drop", reload).finally(() => {
      button.disabled = false;
    });
  });
}

Object.assign(globalThis, {
  CairnStrengthGoalDrop: { buttonHtml: strengthGoalDropButtonHtml, wire: wireStrengthGoalDrop },
});
