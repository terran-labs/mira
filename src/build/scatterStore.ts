/**
 * Where a player's painted plants are kept (#542): in this browser, per world, beside their
 * shaped ground (landStore.ts) and under the same solo gate. The terrain reads them at every
 * generation (scatter.ts, setScatterSource), so a painted world comes back painted.
 */
import { parseScatter, type ScatterStamp } from '../world/terrain/scatter'
import { buildAllowed } from './landStore'

const STORE = 'mira.scatter.v1:'
const cache = new Map<string, readonly ScatterStamp[]>()

export function scatterFor(key: string): readonly ScatterStamp[] {
  const known = cache.get(key)
  if (known) return known
  let stamps: readonly ScatterStamp[] = []
  try { stamps = parseScatter(JSON.parse(localStorage.getItem(STORE + key) ?? 'null')) } catch { stamps = [] }
  if (cache.size > 16) cache.clear()
  cache.set(key, stamps)
  return stamps
}

export function saveScatter(key: string, stamps: readonly ScatterStamp[]): void {
  // Stored as parsed: rounded, clamped and capped, exactly what a reload reads back.
  const kept = parseScatter(stamps)
  cache.set(key, kept)
  try {
    if (kept.length) localStorage.setItem(STORE + key, JSON.stringify(kept))
    else localStorage.removeItem(STORE + key)
  } catch { /* A full or forbidden store loses the save, never the session. */ }
}

/** The painted plants the terrain should generate with: the player's when alone, none in company. */
export function scatterInPlay(key: string, othersInRoom: number): readonly ScatterStamp[] {
  return buildAllowed(othersInRoom) ? scatterFor(key) : NO_SCATTER
}
const NO_SCATTER: readonly ScatterStamp[] = []
