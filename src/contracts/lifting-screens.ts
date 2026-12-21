// The one answer to "does lifting belong on this person's screens?"
// (src/repo/lifting-screens.ts). Payloads a view already loads carry `no_lifting` ONLY
// when the answer is no, so an unset or lifting athlete's bodies are unchanged.
export interface NoLiftingScreens {
  /** Lifting was logged at some point: the history views stay listed. */
  history: boolean;
  /** They run (a recent run, a stated run day or a goal), so the run copy is theirs. */
  runs: boolean;
  /** One plain sentence leading with what they do. */
  lead: string;
}
