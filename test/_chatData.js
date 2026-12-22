// A chat prompt's DATA read back whole: the standing facts ahead of the turn and the rest at
// the end are one DATA to the model, and one to a test (splitChatStanding).
const TURN = "\nDATA:\n";
const STANDING = "\nSTANDING DATA:\n";

export function standingDataOf(prompt) {
  const at = prompt.indexOf(STANDING);
  if (at < 0) return {};
  const from = at + STANDING.length;
  const end = prompt.indexOf("\n", from);
  return JSON.parse(prompt.slice(from, end < 0 ? undefined : end));
}

export const turnDataOf = (prompt) => JSON.parse(prompt.slice(prompt.lastIndexOf(TURN) + TURN.length));

export function chatDataOf(prompt) {
  const standing = standingDataOf(prompt);
  const turn = turnDataOf(prompt);
  const whole = { ...standing, ...turn };
  if (standing.profile) whole.profile = { ...standing.profile, ...turn.profile };
  if (standing.directives) whole.directives = [...standing.directives, ...(turn.directives ?? [])];
  return whole;
}
