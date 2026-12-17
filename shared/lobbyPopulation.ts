/**
 * Unique browsers with active human world participation. `online` is this host's live count.
 * `today` is the rolling day's count across Mira's public hosts (#759); it is left out while that
 * count cannot be read, and the lobby then shows `online` alone. The two are counted separately and
 * reported with different lag, so `today` can briefly trail `online`.
 */
export interface LobbyPopulationSnapshot {
  online: number
  today?: number
}

export function readLobbyPopulation(value: unknown): LobbyPopulationSnapshot | null {
  if (!value || typeof value !== 'object') return null
  const { online, today } = value as Partial<LobbyPopulationSnapshot>
  if (typeof online !== 'number' || !Number.isSafeInteger(online) || online < 0) return null
  if (today === undefined) return { online }
  if (typeof today !== 'number' || !Number.isSafeInteger(today) || today < 0) return null
  return { online, today }
}
