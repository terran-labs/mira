/**
 * Where a player's hand-shaped ground is kept (#542): in this browser, per world, beside the
 * pieces they built. The terrain reads it at every generation (sculpt.ts, setSculptSource), so a
 * shaped world comes back shaped.
 */
import { parseSculpt, type SculptStamp } from '../world/terrain/sculpt'

const STORE = 'mira.land.v1:'
const cache = new Map<string, readonly SculptStamp[]>()

export function landFor(key: string): readonly SculptStamp[] {
  const known = cache.get(key)
  if (known) return known
  let stamps: readonly SculptStamp[] = []
  try { stamps = parseSculpt(JSON.parse(localStorage.getItem(STORE + key) ?? 'null')) } catch { stamps = [] }
  // A handful of worlds at most are visited in one sitting.
  if (cache.size > 16) cache.clear()
  cache.set(key, stamps)
  return stamps
}

export function saveLand(key: string, stamps: readonly SculptStamp[]): void {
  cache.set(key, stamps)
  try {
    if (stamps.length) {
      const round = (v: number) => Math.round(v * 10) / 10
      localStorage.setItem(STORE + key, JSON.stringify(stamps.map(s => ({ t: s.t, x: round(s.x), z: round(s.z), r: round(s.r), a: round(s.a) }))))
    } else localStorage.removeItem(STORE + key)
  } catch { /* A full or forbidden store loses the save, never the session. */ }
}

/**
 * Building is for a world the player has to themself, until rooms carry bases and shaped ground
 * (#542). With anyone else in the room the world is exactly what its seed makes for everyone, so
 * no guest ever sees a host driving on ground or decks that are not there for them.
 */
export function buildAllowed(othersInRoom: number): boolean {
  return !(othersInRoom > 0)
}

/** The stamps the terrain should generate with: the player's when alone, none in company. */
export function landInPlay(key: string, othersInRoom: number): readonly SculptStamp[] {
  return buildAllowed(othersInRoom) ? landFor(key) : NO_LAND
}
const NO_LAND: readonly SculptStamp[] = []
