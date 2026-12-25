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
import { wrapDelta } from '../../../../shared/wrap'
import { type CavernPlacement, type RockSample, centreline, floorAt, rockField, toLocal, toWorld } from './cavernShape'
import { cavernRoofAt } from './cavernVolume'
import { cavernSkylights, hasSkylightAt } from './skyAccess'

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

/**
 * Projected skylight shaft pool strength [0..1] on the cavern floor at cavern-local `(s, t)` for a
 * given sky light direction (sun by day/dusk, moon by night, #805). Returns 0 when the cavern has
 * no overhead skylights or the light source is below the horizon.
 */
export function skylightShaftPool(
  c: CavernPlacement,
  s: number,
  t: number,
  lightDir: { x: number; y: number; z: number },
  ceilingHeight = c.chamberHeight || c.tunnelHeight,
): number {
  const list = cavernSkylights(c)
  if (list.length === 0 || !Number.isFinite(s + t)) return 0
  const len = Math.hypot(lightDir.x, lightDir.y, lightDir.z)
  if (!Number.isFinite(len) || !(len > 0) || !Number.isFinite(lightDir.y) || lightDir.y <= 0.04) return 0
  const lx = lightDir.x / len, ly = lightDir.y / len, lz = lightDir.z / len
  // Project the light beam slant into cavern-local (s, t) coordinates.
  const ls = lx * c.dirX + lz * c.dirZ
  const lt = -lx * c.dirZ + lz * c.dirX
  const drop = Math.max(2, Number.isFinite(ceilingHeight) ? ceilingHeight : 8)
  const shiftS = -(ls / Math.max(0.22, ly)) * drop
  const shiftT = -(lt / Math.max(0.22, ly)) * drop
  let best = 0
  for (let i = 0; i < list.length; i++) {
    const sk = list[i]
    if (!Number.isFinite(sk.radius) || !(sk.radius > 0)) continue
    let skS: number, skT: number
    if (Number.isFinite(sk.s) && Number.isFinite(sk.t)) {
      skS = sk.s!; skT = sk.t!
    } else if (Number.isFinite(sk.x) && Number.isFinite(sk.z)) {
      toLocal(c, sk.x!, sk.z!, _l)
      skS = _l.s; skT = _l.t
    } else continue
    const ds = s - (skS + shiftS)
    const dt = t - (skT + shiftT)
    const softRadius = sk.radius * 1.45 + 1.5
    const dist = Math.hypot(ds, dt)
    if (dist >= softRadius) continue
    const u = Math.max(0, Math.min(1, 1 - dist / softRadius))
    const pool = u * u * (3 - 2 * u) * Math.min(1, ly * 2.2)
    if (pool > best) best = pool
  }
  return best
}

/** Points from a solved cave's pool out over its doorstep, metres of doorstep, and how a ray looks past its hill. */
const POOL_SAMPLES = 12
const DOORSTEP = 10
const FAR_STEP = 8
const FAR_REACH = 600
/** Half its pool and doorstep in the sun, and a cave's walls get all the light that water throws. */
export const POOL_SUN = 2

/**
 * Share of a solved cave's pool and doorstep (#819) that the sun reaches: past its own brow, and past
 * the land beyond it, since a mouth often lies in the shadow of the mountain across the valley.
 */
function poolSunShare(data: TerrainData, c: CavernPlacement, dx: number, dy: number, dz: number, land?: (x: number, z: number) => number): number {
  const { pool, water } = c.solved!, m = c.mouths?.[0] ?? c.solved!.mouth
  const out = Math.hypot(m.x - pool.x, m.z - pool.z) || 1
  const ox = (m.x - pool.x) / out, oz = (m.z - pool.z) / out
  let lit = 0
  for (let i = 0; i < POOL_SAMPLES; i++) {
    const along = (out + DOORSTEP) * i / (POOL_SAMPLES - 1), x0 = pool.x + ox * along, z0 = pool.z + oz * along
    const y0 = (along > out ? Math.max(water, cavernRoofAt(data, c, x0, z0)) : water) + LIFT
    let clear = true, d = STEP
    for (; clear && d <= REACH; d += STEP) {
      const x = x0 + dx * d, y = y0 + dy * d, z = z0 + dz * d, ground = cavernRoofAt(data, c, x, z)
      if (y > ground + 6) break
      toLocal(c, x, z, _l)
      clear = rockField(c, _l.s, _l.t, y, ground, _sample).value <= 0
    }
    if (land) for (; clear && d <= FAR_REACH; d += FAR_STEP) clear = y0 + dy * d > land(x0 + dx * d, z0 + dz * d)
    if (clear) lit++
  }
  return lit / POOL_SAMPLES
}

/** Share of the floor's sample points with a clear line to the sun (mouths and overhead skylights); 0 when sun is down. */
export function cavernSunShare(data: TerrainData, c: CavernPlacement, sun: { x: number; y: number; z: number }, land?: (x: number, z: number) => number): number {
  const len = Math.hypot(sun.x, sun.y, sun.z)
  if (!Number.isFinite(len) || !(len > 0) || !Number.isFinite(sun.y) || sun.y <= 0) return 0
  const dx = sun.x / len, dy = sun.y / len, dz = sun.z / len
  if (c.solved) return poolSunShare(data, c, dx, dy, dz, land)
  let lit = 0
  let total = 0
  const traceOpen = (s: number, t: number): boolean => {
    toWorld(c, s, t, _w)
    const x0 = _w.x, z0 = _w.z, y0 = floorAt(c, s) + LIFT
    for (let d = STEP; d <= REACH; d += STEP) {
      const x = x0 + dx * d, y = y0 + dy * d, z = z0 + dz * d
      const ground = cavernRoofAt(data, c, x, z)
      // Clear of the hill and its collar: nothing above can shade it.
      if (y > ground + 6) return true
      toLocal(c, x, z, _l)
      if (hasSkylightAt(c, _l.s, _l.t, x, z, data.size)) continue
      if (rockField(c, _l.s, _l.t, y, ground, _sample).value > 0) return false
    }
    return true
  }
  const sStart = c.portal + 2
  const sEnd = c.through && c.exitPortal !== undefined ? Math.max(sStart + 2, c.exitPortal - 2) : c.length
  for (let i = 0; i < SAMPLES; i++) {
    const s = sStart + (sEnd - sStart) * (i / (SAMPLES - 1))
    total++
    if (traceOpen(s, centreline(c, s))) lit++
  }
  // Include overhead skylight floor pools so sunlit vaulted chambers accurately reduce redundant bounce fill (#805).
  for (const sk of cavernSkylights(c)) {
    if (!Number.isFinite(sk.radius) || !(sk.radius > 0)) continue
    let skS: number, skT: number
    if (Number.isFinite(sk.s) && Number.isFinite(sk.t)) { skS = sk.s!; skT = sk.t! }
    else if (Number.isFinite(sk.x) && Number.isFinite(sk.z)) {
      const sx = data.size > 0 ? c.x + wrapDelta(c.x, sk.x!, data.size) : sk.x!
      const sz = data.size > 0 ? c.z + wrapDelta(c.z, sk.z!, data.size) : sk.z!
      toLocal(c, sx, sz, _l); skS = _l.s; skT = _l.t
    }
    else continue
    total++
    if (traceOpen(skS, skT)) lit++
  }
  return total > 0 ? lit / total : 0
}
