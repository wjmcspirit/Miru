/**
 * An older server still reports the default name it was set up with. Only the exact defaults are
 * renamed; a name the viewer chose is theirs and is shown unchanged.
 */
export function brandServerName(name: string | null | undefined): string {
  const value = (name || "").trim()
  if (!value || value === "Tuvo" || value === "Tuvo Server") return "TUVO SERVER"
  return value.replace(/\s+Tuvo$/i, " TUVO")
}
