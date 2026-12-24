/**
 * Unique browsers with active human world participation. Each count is present only while it can
 * be stated exactly, and a present zero is a confirmed zero:
 * - `online` is this host's live count. It is left out just after the registry wakes, until every
 *   room it remembers has reported again or that room's lease has run out (#759).
 * - `today` is the rolling day's count across Mira's public hosts (#759). It is left out while it
 *   cannot be read, and the lobby then shows `online` alone.
 * The two are counted separately and reported with different lag, so `today` can briefly trail
 * `online`. A snapshot always carries at least one of them.
 */
export interface LobbyPopulationSnapshot {
  online?: number
  today?: number
}

/** A present count must be a non-negative whole number; absent stays absent. */
const count = (value: unknown): number | undefined | null =>
  value === undefined ? undefined : typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null

/**
 * The snapshot, or null when there is none to show: nothing sent, neither count present, or any
 * present count malformed (one bad field discards the whole snapshot rather than half of it).
 */
export function readLobbyPopulation(value: unknown): LobbyPopulationSnapshot | null {
  if (!value || typeof value !== 'object') return null
  const raw = value as Record<string, unknown>
  const online = count(raw.online), today = count(raw.today)
  if (online === null || today === null || (online === undefined && today === undefined)) return null
  return { ...(online !== undefined ? { online } : {}), ...(today !== undefined ? { today } : {}) }
}
