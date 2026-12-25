import { WAVE_MAX_AMPLITUDE } from '../../../../shared/water/waves'
import { wrapCoord, wrapDelta, wrapDistance } from '../../../../shared/wrap'
import { fernSites } from '../../terrain/ArchipelagoFerns'
import { lavaSurfaceAt } from '../../terrain/lava'
import { structuralOccupancy } from '../../terrain/sceneryOccupancy'
import { designedArrival } from '../../terrain/spawn'
import { plantedTropicFlora } from '../../terrain/tropicFlora/tropicLayout'
import { plantClearance } from '../plantClearance'
import type { WorldFaunaContext } from '../worldFauna'

export interface SandSeat {
  x: number
  y: number
  z: number
  heading: number
  up: { x: number; y: number; z: number }
}

export interface Shore {
  pair: [SandSeat, SandSeat]
  park: { x: number; z: number }
  perch: SandSeat
  lagoon: { x: number; z: number }
  sea: number
}

const turn = Math.PI * 2
const flat = Math.cos(6 * Math.PI / 180)
const easy = Math.cos(12 * Math.PI / 180)
export const circuit = 12

/** Search outwards from the landing area. All players use the settled sea and
 * the collider triangles, independent of the waves, the clock and draw quality. */
export function* findShore(
  ctx: Pick<WorldFaunaContext, 'data' | 'sampler' | 'clear' | 'plants'>, sea: number,
): Generator<void, Shore | undefined> {
  const { data, sampler } = ctx
  if (data.settings.dry > 0) return
  const { size, cell } = data
  // Only the position matters. The welcome camera chooses a bearing separately.
  const start = designedArrival(sampler)
  const structures = structuralOccupancy(data)
  // The forest index omits the Tropic canopy. Include the prop roots
  // at the ends of the fig's boughs and the full spread of the ferns.
  const flora = plantedTropicFlora(data, sea)
  const reserve = (x: number, z: number, radius: number) =>
    structures.register({ x, z, radius, clearance: 0, category: 'plant' })
  for (const site of flora?.canopy ?? []) reserve(site.x, site.z, 7.7 * site.scale)
  for (const site of flora?.lagoon ?? []) reserve(site.x, site.z, site.radius)
  for (const grove of fernSites(sampler)) for (const f of grove) reserve(f.x, f.z, 2.7 * f.scale)
  const plants = plantClearance(size, ctx.plants ?? [], 'reach')
  const open = (x: number, z: number, r: number) =>
    !structures.overlaps(x, z, r) && plants.circle(x, z, r) && (ctx.clear?.(x, z, r) ?? true)
  yield
  const high = sea + WAVE_MAX_AMPLITUDE
  const height = (x: number, z: number) => sampler.heightAt(x, z)
  const dry = (x: number, z: number) => height(x, z) > lavaSurfaceAt(data.lava, x, z, high)
  const normal = { x: 0, y: 1, z: 0 }

  function seat(x: number, z: number, heading: number, room: number): SandSeat | undefined {
    const y = height(x, z)
    if (y < high + room || y >= sea + 5 || !dry(x, z) || !open(x, z, 1)) return
    const up = sampler.normalAt(x, z, { ...normal })
    if (up.y < flat) return
    // Reject a crease between the toes. Each bird stands in its own plane.
    for (const dx of [-.21, .21]) for (const dz of [-.21, .21]) {
      const plane = y - (dx * up.x + dz * up.z) / up.y
      if (Math.abs(height(x + dx, z + dz) - plane) > .002) return
    }
    return { x: wrapCoord(x, size), y, z: wrapCoord(z, size), up, heading }
  }

  function approach(x: number, z: number, heading: number) {
    const hx = Math.cos(heading), hz = Math.sin(heading)
    const px = x + 8 * hx, pz = z + 8 * hz
    if (!open(px, pz, 4) || sampler.normalAt(px, pz, normal).y < easy || !dry(px, pz)) return
    // Dry wheels all round, then room behind the car for the chase camera.
    for (let i = 0; i < 8; i++) {
      const a = i * turn / 8
      if (!dry(px + 3 * Math.cos(a), pz + 3 * Math.sin(a))) return
    }
    const y = height(x, z), py = height(px, pz)
    if (py < y - .15 || !open(px + 5 * hx, pz + 5 * hz, 5.5)) return
    for (let i = 1; i < 8; i++) {
      const u = x + i * hx, v = z + i * hz
      if (!open(u, v, 1) || height(u, v) > y + (py + 1 - y) * i / 8) return
    }
    return { x: wrapCoord(px, size), z: wrapCoord(pz, size) }
  }

  function beach(x: number, z: number) {
    const home = Math.atan2(wrapDelta(z, start.z, size), wrapDelta(x, start.x, size))
    const directions: (Shore['park'] | false | undefined)[] = []
    const parkingAt = (i: number) => directions[i] ??= approach(x, z, home + i * turn / 8) ?? false
    for (const i of [0, 1, 7, 2, 6, 3, 5, 4]) {
      const park = parkingAt(i)
      if (!park || !parkingAt((i + 7) % 8) || !parkingAt((i + 1) % 8)) continue
      const a = home + i * turn / 8
      const dx = -.68 * Math.sin(a), dz = .68 * Math.cos(a)
      // Shoulder to shoulder. Both face the opening with a slight turn towards one another.
      const first = seat(x - dx, z - dz, a + .19, 2)
      const second = seat(x + dx, z + dz, a - .19, 2)
      if (first && second) return { pair: [first, second] as [SandSeat, SandSeat], park }
    }
  }

  function water(x: number, z: number) {
    // All vertices of all triangles under the loop must lie below the sea.
    const r = circuit + 1
    const y = height(x, z)
    if (y >= sea || y < sea - 16 || !open(x, z, r)) return false
    const x0 = Math.floor((x + size / 2 - r) / cell) * cell - size / 2
    const z0 = Math.floor((z + size / 2 - r) / cell) * cell - size / 2
    for (let u = x0; u < x + r + cell; u += cell) for (let v = z0; v < z + r + cell; v += cell) {
      if (height(u, v) >= sea - .3) return false
    }
    return true
  }

  function terns(x: number, z: number, park: Shore['park']) {
    for (let d = 28; d <= 160; d += 12) for (let i = 0; i < 16; i++) {
      const a = turn * i / 16
      const u = x + d * Math.cos(a), v = z + d * Math.sin(a)
      if (!water(u, v)) continue
      // A lookout at the water side of the beach, well outside the dancers' parking space.
      for (let j = 0; j < 16; j++) {
        const b = a + (j % 2 ? j + 1 : -j) * turn / 32
        const px = x + 7 * Math.cos(b), pz = z + 7 * Math.sin(b)
        if (wrapDistance(px, pz, park.x, park.z, size) < 6) continue
        const perch = seat(px, pz, Math.atan2(v - pz, u - px), .35)
        if (perch) return { perch, lagoon: { x: wrapCoord(u, size), z: wrapCoord(v, size) } }
      }
      // Every lagoon tries the same sixteen places on land, in a different order.
      return
    }
  }

  // Walk square rings of the height grid, starting beside the arrival. Reject
  // steep or submerged triangles before asking about vegetation or parking.
  const { heights, resolution } = data, n = resolution - 1
  const ix = Math.floor((start.x + size / 2) / cell), iz = Math.floor((start.z + size / 2) / cell)
  const limit = Math.round(n / 2), rise2 = (cell * Math.tan(Math.PI / 30)) ** 2
  let tried = 0, scanned = 0
  for (let radius = 0; radius <= limit; radius++) {
    for (let dz = -radius; dz <= radius; dz++) {
      const row = (iz + dz + n) % n
      const stride = Math.abs(dz) === radius ? 1 : 2 * radius
      for (let dx = -radius; dx <= radius; dx += stride) {
        if (++scanned % 2048 === 0) yield
        const col = (ix + dx + n) % n, k = row * resolution + col
        const h = heights[k], u = heights[k + 1], v = heights[k + resolution]
        const y = (h + u + v) / 3
        if (y < high + 2 || y >= sea + 5 || (u - h) ** 2 + (v - h) ** 2 > rise2) continue
        const x = (col + 1 / 3) * cell - size / 2, z = (row + 1 / 3) * cell - size / 2
        if (!open(x, z, 2)) continue
        // An inland plateau can have thousands of level spots but no lagoon.
        if (++tried > 96) return
        yield
        const dancers = beach(x, z)
        if (!dancers) continue
        const nest = terns(x, z, dancers.park)
        if (nest) return { ...dancers, ...nest, sea }
      }
    }
  }
}
