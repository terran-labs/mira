/**
 * The copied Diagnostics report's line on the ground the current world is wearing (#926): its
 * photographs, or the generated ground and why. The terrain supplies it, so core imports no terrain.
 */
let read: (() => string) | null = null

export function setGroundReport(source: () => string): void {
  read = source
}

export function groundReportLine(): string {
  return `Ground: ${read?.() ?? 'no world built yet'}`
}
