/**
 * Where ash falls on a world that burns (#954): thick round the crater and the smoking vents, drawn out
 * down the wind from each, and none far up the wind. Ash that fell evenly everywhere would read as a
 * filter on the screen, not as something the mountain does.
 *
 * It follows the room's prevailing wind, which has no gusts in it and swings slowly. The wind at the
 * camera would not do: it gusts and veers every few seconds, and at 600 m that throws the whole plume
 * from one valley to the next.
 */
import { wrapDelta } from '../../../../shared/wrap'
import type { Terrain } from '../../Terrain'

/** One thing that throws ash: the ground it covers in still air (m), how far down the wind it reaches (m), and its share. */
export interface AshSource { x: number; z: number; round: number; reach: number; strength: number }
export interface AshField {
  sources: readonly AshSource[]
  /** Height over which there is no ash, metres. */
  top: number
}

/** The plume stands this far over the highest thing that throws it, metres. */
export const ASH_RISE = 180
/** Metres it widens to each side for every metre down the wind. */
const SPREAD = 0.5
/** Prevailing wind strength (0 to 1) at which the plume is fully drawn out. */
const DRAWN_OUT = 0.12

const NONE: AshField = { sources: [], top: -Infinity }
/** From `a` to `b` the short way round the world. */
const apart = (a: number, b: number, wrap: number | undefined) => (wrap && wrap > 0 ? wrapDelta(a, b, wrap) : b - a)
const smooth = (lo: number, hi: number, v: number) => { const t = Math.min(1, Math.max(0, (v - lo) / (hi - lo))); return t * t * (3 - 2 * t) }

/** What throws ash on this world: its crater, and every smoking cone and pool outside it. */
export function ashField(terrain: Pick<Terrain, 'vents' | 'summit' | 'wrapSize'>): AshField {
  const vents = terrain.vents?.() ?? []
  if (!vents.length) return NONE
  const sources: AshSource[] = [], crater = terrain.summit?.() ?? null, wrap = terrain.wrapSize
  // A plume ends inside half a world, so it never meets its own other side.
  const most = wrap && wrap > 0 ? wrap * 0.46 : Infinity
  let top = -Infinity
  if (crater) {
    const reach = Math.min(most, 900)
    sources.push({ x: crater.x, z: crater.z, round: Math.min(reach * 0.5, Math.max(60, crater.rimRadius)), reach, strength: 1 })
    top = crater.rimHeight
  }
  for (const v of vents) {
    if (v.kind !== 'smoke') continue
    if (crater && Math.hypot(apart(crater.x, v.x, wrap), apart(crater.z, v.z, wrap)) < crater.rimRadius) continue
    sources.push({ x: v.x, z: v.z, round: 20 + 4 * v.size, reach: Math.min(most, 320), strength: 0.6 })
    top = Math.max(top, v.y)
  }
  return sources.length ? { sources, top: top + ASH_RISE } : NONE
}

/** How much of the full ashfall lands at a place, 0 to 1, with the wind blowing toward `heading` at `strength` (0 to 1). */
export function ashShare(field: AshField, x: number, z: number, heading: number, strength: number, wrap: number | undefined): number {
  const cos = Math.cos(heading), sin = Math.sin(heading), wind = smooth(0, DRAWN_OUT, strength)
  let clear = 1
  for (const s of field.sources) {
    const dx = apart(s.x, x, wrap), dz = apart(s.z, z, wrap)
    const far = Math.hypot(dx, dz)
    if (far >= s.reach) continue
    const along = dx * cos + dz * sin, across = (dz * cos - dx * sin) / (s.round + SPREAD * Math.max(0, along))
    const round = 1 - smooth(s.round, Math.min(s.reach, s.round * 3), far)
    const drawn = wind * smooth(-s.round, s.round, along) * Math.exp(-across * across) * (1 - smooth(s.reach * 0.35, s.reach, far))
    clear *= 1 - s.strength * Math.max(round, drawn)
  }
  const share = 1 - clear
  return Number.isFinite(share) ? share : 0
}
