/** Sex as the formulas read it: "female" / "male" by its first letter ("F", "Female", "woman"), else null (unset). */
export function profileSex(p: any): "female" | "male" | null {
  const s = String(p?.sex ?? "")
    .trim()
    .toLowerCase();
  return /^[fw]/.test(s) ? "female" : s.startsWith("m") ? "male" : null;
}
