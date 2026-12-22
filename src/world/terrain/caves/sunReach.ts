/**
 * How much of a cavern's floor the sun lights directly right now (#602), from 0 to 1.
 *
 * The cave fill (rockMaterial.ts, light.caveBounce) makes up the light a cavern lacks. Judging that
 * per pixel mistakes a dark tyre track or a small contact shadow for a dark cave and lights it up,
 * so the fill is judged per cavern instead, from this figure: a cavern the sun looks into gets
 * little or no fill, one it can't reach gets all of it. Low frequency by construction, so marks
 * and shadows inside a cave keep their darkness.
 *
 * It marches a ray toward the sun from points along the floor's centreline through the same rock
 * field the cavern is meshed from (cavernShape.ts), over the hill as it was before the carve. Plain
 * numbers, no renderer: Caverns.ts calls it when the sun has moved, not every frame.
 */
import type { TerrainData } from '../generate'
import { type CavernPlacement, type RockSample, centreline, floorAt, rockField, toLocal, toWorld } from './cavernShape'
import { cavernRoofAt } from './cavernVolume'

/** Floor points sampled from just inside the portal to the chamber's centre. */
const SAMPLES = 16
/** Metres a ray steps, and the farthest it looks. */
const STEP = 0.75
const REACH = 90
/** Height over the floor a sample stands at: a wheel's, so a ripple does not shade it. */
const LIFT = 0.4

const _sample: RockSample = { value: 0, skin: 0 }
const _w = { x: 0, z: 0 }
const _l = { s: 0, t: 0 }

/** Share of the floor's sample points with a clear line to the sun; 0 when the sun is down. */
export function cavernSunShare(data: TerrainData, c: CavernPlacement, sun: { x: number; y: number; z: number }): number {
  const len = Math.hypot(sun.x, sun.y, sun.z)
  if (!Number.isFinite(len) || !(len > 0) || !Number.isFinite(sun.y) || sun.y <= 0) return 0
  const dx = sun.x / len, dy = sun.y / len, dz = sun.z / len
  let lit = 0
  const sStart = c.portal + 2
  const sEnd = c.through && c.exitPortal !== undefined ? Math.max(sStart + 2, c.exitPortal - 2) : c.length
  for (let i = 0; i < SAMPLES; i++) {
    const s = sStart + (sEnd - sStart) * (i / (SAMPLES - 1))
    toWorld(c, s, centreline(c, s), _w)
    const x0 = _w.x, z0 = _w.z, y0 = floorAt(c, s) + LIFT
    let open = true
    for (let d = STEP; d <= REACH; d += STEP) {
      const x = x0 + dx * d, y = y0 + dy * d, z = z0 + dz * d
      const ground = cavernRoofAt(data, c, x, z)
      // Clear of the hill and its collar: nothing above can shade it.
      if (y > ground + 6) break
      toLocal(c, x, z, _l)
      if (rockField(c, _l.s, _l.t, y, ground, _sample).value > 0) { open = false; break }
    }
    if (open) lit++
  }
  return lit / SAMPLES
}
