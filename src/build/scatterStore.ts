/**
 * Where a player's painted plants are kept (#542): in this browser, per world, beside their
 * shaped ground (landStore.ts) and under the same solo gate. The terrain reads them at every
 * generation (scatter.ts, setScatterSource), so a painted world comes back painted.
 */
import { parseScatter, type KeepOut, type ScatterStamp } from '../world/terrain/scatter'
import { buildAllowed, inPlay, type RoomSide } from './landStore'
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

/** The painted plants the terrain should generate with (landStore.ts inPlay): the room's where it carries builds. */
export function scatterInPlay(key: string, othersInRoom: number, room?: RoomSide & { scatter(key: string): readonly ScatterStamp[] | null }): readonly ScatterStamp[] {
  return inPlay(key, othersInRoom, room, room?.scatter(key), () => scatterFor(key), NO_SCATTER)
}
const NO_SCATTER: readonly ScatterStamp[] = []

/**
 * The pieces built in this world as ground painted trees keep off (scatter.ts KeepOut), read from
 * the build save itself so the first generation of a reload already knows them. In a room that
 * carries builds they are the room's pieces, so every screen grows the same trees; in company in
 * a room that carries none there are none, for the same reason.
 */
export function keepOutFor(key: string, othersInRoom = 0, room?: RoomSide & { pieces(key: string): readonly unknown[] | null }): readonly KeepOut[] {
  if (!room?.live && !buildAllowed(othersInRoom)) return []
  let raw: unknown = null
  if (room?.live && (room.heldWorld === key || !room.mayEdit)) raw = { v: 1, pieces: room.pieces(key) ?? [] }
  else try { raw = JSON.parse(localStorage.getItem(BUILD_STORE + key) ?? 'null') } catch { raw = null }
  const out: KeepOut[] = []
  for (const piece of parseSave(raw).pieces) { const f = pieceFootprint(piece); if (f && f.r > 0) out.push(f) }
  // The player's own vehicle (#542 review, finding 4e): no painted trunk is planted on it or within
  // reach of it. Read live from the game; absent before the first world has a vehicle. Only alone:
  // each screen has its own vehicle, and in company every screen must grow the same trees.
  const v = othersInRoom > 0 ? null : vehicleAt()
  if (v) out.push({ x: v.x, z: v.z, x2: v.x, z2: v.z, r: VEHICLE_REACH, vehicle: true })
  return out
}

/** Room round the player's vehicle a painted tree keeps clear of, m: its half length and a turn's swing. */
export const VEHICLE_REACH = 7
/** Snapped to this many metres, so a vehicle settling on its suspension does not regenerate the world. */
const VEHICLE_SNAP = 2
let vehicleSource: () => { x: number; z: number } | null = () => {
  try {
    const p = (globalThis as { mira?: { player?: { body?: { translation(): { x: number; z: number } } } } }).mira?.player?.body?.translation()
    return p && Number.isFinite(p.x) && Number.isFinite(p.z) ? p : null
  } catch { return null }
}
/** For tests: where the vehicle is. */
export function setVehicleSource(read: () => { x: number; z: number } | null): void { vehicleSource = read }
function vehicleAt(): { x: number; z: number } | null {
  const v = vehicleSource()
  return v ? { x: Math.round(v.x / VEHICLE_SNAP) * VEHICLE_SNAP, z: Math.round(v.z / VEHICLE_SNAP) * VEHICLE_SNAP } : null
}
/** BuildMode.ts STORE: where a world's built pieces are kept. */
const BUILD_STORE = 'mira.build.v1:'
