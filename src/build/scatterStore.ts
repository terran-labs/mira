/**
 * Where a player's painted plants are kept (#542): in this browser, per world, beside their
 * shaped ground (landStore.ts) and under the same solo gate. The terrain reads them at every
 * generation (scatter.ts, setScatterSource), so a painted world comes back painted.
 */
import { parseScatter, type KeepOut, type ScatterStamp } from '../world/terrain/scatter'
import { buildAllowed } from './landStore'
import { parseSave, pieceFootprint } from './playerBase'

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

/**
 * The pieces built in this world as ground painted trees keep off (scatter.ts KeepOut), read from
 * the build save itself so the first generation of a reload already knows them.
 */
export function keepOutFor(key: string): readonly KeepOut[] {
  let raw: unknown = null
  try { raw = JSON.parse(localStorage.getItem(BUILD_STORE + key) ?? 'null') } catch { raw = null }
  const out: KeepOut[] = []
  for (const piece of parseSave(raw).pieces) { const f = pieceFootprint(piece); if (f && f.r > 0) out.push(f) }
  return out
}
/** BuildMode.ts STORE: where a world's built pieces are kept. */
const BUILD_STORE = 'mira.build.v1:'
