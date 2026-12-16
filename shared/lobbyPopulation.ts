/** Unique browsers with active human world participation. */
export interface LobbyPopulationSnapshot {
  online: number
  today: number
}

export function readLobbyPopulation(value: unknown): LobbyPopulationSnapshot | null {
  if (!value || typeof value !== 'object') return null
  const { online, today } = value as Partial<LobbyPopulationSnapshot>
  if (typeof online !== 'number' || !Number.isSafeInteger(online) || online < 0
    || typeof today !== 'number' || !Number.isSafeInteger(today) || today < online) return null
  return { online, today }
}
