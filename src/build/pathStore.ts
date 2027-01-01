/**
 * Where a player's roads and rivers are kept (#542): in this browser, per world, beside their
 * hand-shaped ground (landStore.ts). The terrain reads them at every generation
 * (playerPaths.ts, setPathsSource), so a world comes back with its roads and rivers.
 *
 * Stored as { v: 1, r: [[x0, z0, x1, z1, ...], ...], s: [[x, z], ...] } under
 * `mira.paths.v1:<world>`; parsePaths drops anything malformed on the way in.
 */
import { NO_PATHS, parsePaths, type PlayerPaths } from '../world/terrain/playerPaths'
import { inPlay, type RoomSide } from './landStore'

const STORE = 'mira.paths.v1:'
const cache = new Map<string, PlayerPaths>()

export function pathsFor(key: string): PlayerPaths {
  const known = cache.get(key)
  if (known) return known
  let paths: PlayerPaths = NO_PATHS
  try { paths = parsePaths(JSON.parse(localStorage.getItem(STORE + key) ?? 'null')) } catch { paths = NO_PATHS }
  if (cache.size > 16) cache.clear()
  cache.set(key, paths)
  return paths
}

export function savePaths(key: string, paths: PlayerPaths): void {
  const clean = parsePaths(paths)
  cache.set(key, clean)
  try {
    if (clean.r.length || clean.s.length) localStorage.setItem(STORE + key, JSON.stringify(clean))
    else localStorage.removeItem(STORE + key)
  } catch { /* A full or forbidden store loses the save, never the session. */ }
}

/** The paths the terrain should generate with (landStore.ts inPlay): the room's where it carries builds. */
export function pathsInPlay(key: string, othersInRoom: number, room?: RoomSide & { paths(key: string): PlayerPaths | null }): PlayerPaths {
  return inPlay(key, othersInRoom, room, room?.paths(key), () => pathsFor(key), NO_PATHS)
}
