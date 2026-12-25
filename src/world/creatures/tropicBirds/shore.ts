import { WAVE_MAX_AMPLITUDE } from '../../../../shared/water/waves'
import { wrapCoord, wrapDelta, wrapDistance } from '../../../../shared/wrap'
import { spaceBaseSolids } from '../../architecture/baseFootprint'
import { fernSites } from '../../terrain/ArchipelagoFerns'
import { lavaSurfaceAt } from '../../terrain/lava'
import { SceneryOccupancy, structuralOccupancy } from '../../terrain/sceneryOccupancy'
import { designedArrival, materializationPointOf } from '../../terrain/spawn'
import { plantedTropicFlora } from '../../terrain/tropicFlora/tropicLayout'
import { plantClearance } from '../plantClearance'
import type { WorldFaunaContext } from '../worldFauna'
import { skyHeights, skySweep } from './flight'

export interface SandSeat {
  x: number
  y: number
  z: number
  heading: number
  up: { x: number; y: number; z: number }
}

export interface Shore {
  /** The two dancers a visitor parks before. */
  pair: [SandSeat, SandSeat]
  /** Every pair on the beach, that one first. */
  pairs: [SandSeat, SandSeat][]
  park: { x: number; z: number }
  perch: SandSeat
  lagoon: { x: number; z: number }
  /** The middle of the air the birds on the wing keep to. `y` is the ground or the water it flies over, or higher where trees stand. */
  sky: { x: number; y: number; z: number; /** The way an arriving driver looks there, a heading. */ facing: number }
  sea: number
}

const turn = Math.PI * 2
const flat = Math.cos(6 * Math.PI / 180)
const easy = Math.cos(12 * Math.PI / 180)
export const circuit = 12
/** The most pairs of boobies on one beach. */
export const couples = 4
/** Up to here over the sea the sand is bare. Grass begins above it (SHORE_MARGIN, terrain/groundcover.ts). */
const bare = 1.8
/** How far from the arrival bare sand is looked for before any dry, level ground will do, metres. */
const strand = 140

/** The top of the highest leaf of a tree of scale 1 over its foot, metres (terrain/tropicFlora/tropicSpecies.ts). */
export const crownTop = { sunscroll: 15.5, 'cathedral-fig': 10.5 } as const
/** How far its boughs reach. */
const boughs = 7.7
/** Over the ground, metres: up here only the trees and the buildings still count. */
const aloft = 13

type Air = (x: number, z: number, r: number, y?: number) => boolean
const around = new WeakMap<Shore, Air>()
const trees = new WeakMap<Shore, (x: number, z: number, r: number) => number>()
/** Whether the air over a circle is free of trees, plants and buildings, from the ground up or at the height `y`.
 * Over a landing pad or a road it is, though nobody may nest there. */
export const openAround = (shore: Shore) => around.get(shore)
/** The top of the highest tree over a circle, minus infinity where there is none. */
export const crownsAround = (shore: Shore) => trees.get(shore)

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
  // What stands up into the air. A visitor is parked on a landing pad, and that is where a tern comes to look.
  // A building counts at every height, for it may have a tower.
  const tall = new SceneryOccupancy(size), low = new SceneryOccupancy(size)
  const stands = (x: number, z: number, radius: number, category: string) => tall.register({ x, z, radius, clearance: 0, category })
  if (data.monument) stands(data.monument.x, data.monument.z, data.monument.radius, 'monument')
  for (const a of data.arches ?? []) stands(a.x, a.z, a.halfSpan + 2 * a.pierRadius, 'arch')
  for (const a of data.architectures ?? []) stands(a.x, a.z, a.radius * a.scale, 'architecture')
  for (const base of data.spaceBases ?? []) for (const s of spaceBaseSolids(base)) stands(s.x, s.z, s.r, 'spaceBase')
  const reserve = (x: number, z: number, radius: number) => {
    for (const index of [structures, low]) index.register({ x, z, radius, clearance: 0, category: 'plant' })
  }
  // The trees have a height of their own, for a tern may fly over them.
  const canopy = flora?.canopy ?? [], crowns = new SceneryOccupancy(size)
  for (const { x, z, scale } of canopy) for (const index of [structures, crowns]) {
    index.register({ x, z, radius: boughs * scale, clearance: 0, category: 'plant' })
  }
  /** The top of the highest tree over a circle. */
  function crown(x: number, z: number, r: number) {
    let top = -Infinity
    if (crowns.overlaps(x, z, r)) for (const s of canopy) {
      if (wrapDistance(s.x, s.z, x, z, size) < r + boughs * s.scale) top = Math.max(top, s.y + crownTop[s.kind] * s.scale)
    }
    return top
  }
  for (const site of flora?.lagoon ?? []) reserve(site.x, site.z, site.radius)
  for (const grove of fernSites(sampler)) for (const f of grove) reserve(f.x, f.z, 2.7 * f.scale)
  const plants = plantClearance(size, ctx.plants ?? [], 'reach')
  const open = (x: number, z: number, r: number) =>
    !structures.overlaps(x, z, r) && plants.circle(x, z, r) && (ctx.clear?.(x, z, r) ?? true)
  const clear = (x: number, z: number, r: number) =>
    !low.overlaps(x, z, r) && plants.circle(x, z, r) && (ctx.clear?.(x, z, r) ?? true)
  const air: Air = (x, z, r, y = -Infinity) =>
    !tall.overlaps(x, z, r) && (y >= Math.max(sea, height(x, z)) + aloft || clear(x, z, r)) && crown(x, z, r) <= y
  yield
  const high = sea + WAVE_MAX_AMPLITUDE
  const height = (x: number, z: number) => sampler.heightAt(x, z)
  const dry = (x: number, z: number) => height(x, z) > lavaSurfaceAt(data.lava, x, z, high)
  const normal = { x: 0, y: 1, z: 0 }

  function seat(x: number, z: number, heading: number, room: number, top = 5): SandSeat | undefined {
    const y = height(x, z)
    if (y < high + room || y >= sea + top || !dry(x, z) || !open(x, z, 1)) return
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

  /** Two birds side by side. Each faces halfway between the other and the open sand. */
  function couple(x: number, z: number, a: number, room: number, top: number): [SandSeat, SandSeat] | undefined {
    const dx = -.4 * Math.sin(a), dz = .4 * Math.cos(a)
    const first = seat(x - dx, z - dz, a + Math.PI / 4, room, top)
    const second = first && seat(x + dx, z + dz, a - Math.PI / 4, room, top)
    return second && [first, second]
  }

  function beach(x: number, z: number, room: number, top: number) {
    const home = Math.atan2(wrapDelta(z, start.z, size), wrapDelta(x, start.x, size))
    const directions: (Shore['park'] | false | undefined)[] = []
    const parkingAt = (i: number) => directions[i] ??= approach(x, z, home + i * turn / 8) ?? false
    for (const i of [0, 1, 7, 2, 6, 3, 5, 4]) {
      const park = parkingAt(i)
      if (!park || !parkingAt((i + 7) % 8) || !parkingAt((i + 1) % 8)) continue
      const a = home + i * turn / 8, pair = couple(x, z, a, room, top)
      if (pair) return { pair, park, a }
    }
  }

  /** The other pairs, each standing apart, out of the way of a car that comes to see the first. */
  function* company(x: number, z: number, a: number, pair: Shore['pair'], park: Shore['park'], perch: SandSeat) {
    const pairs = [pair], places = [{ x, z }]
    const gap = (p: { x: number; z: number }, u: number, v: number) => wrapDistance(p.x, p.z, u, v, size)
    for (const top of [bare, 5]) for (const d of [3, 4.2, 5.6, 7.2, 9, 11, 13.5, 16, 19]) {
      yield
      for (let i = 0; i < 16 && pairs.length < couples; i++) {
        // To either side along the water first.
        const b = a + Math.PI / 2 + (i % 2 ? Math.PI : 0) + ((i >> 1) + 1 >> 1) * ((i >> 1) % 2 ? 1 : -1) * turn / 16
        const u = x + d * Math.cos(b), v = z + d * Math.sin(b)
        if (gap(park, u, v) < 6 || gap(perch, u, v) < 2 || places.some(p => gap(p, u, v) < 2.8)) continue
        const k = Math.min(8, Math.max(0, d * Math.cos(b - a)))
        if (gap({ x: x + k * Math.cos(a), z: z + k * Math.sin(a) }, u, v) < 2.4) continue
        const next = couple(u, v, a + (pairs.length % 2 ? .5 : -.4), .05, top)
        if (next) { pairs.push(next); places.push({ x: u, z: v }) }
      }
    }
    return pairs
  }

  /** Where they fly: in the first view from the arrival, clear of all that stands up. Over a yard, a pad or a
   * road it may, and over trees, as high as they ask. */
  function* airspace(lagoon: Shore['lagoon']) {
    const view = materializationPointOf(sampler).heading, from = height(start.x, start.z)
    let best: Shore['sky'] | undefined, least = Infinity
    for (const d of [30, 26, 36, 44, 54, 66]) for (let i = 0; i < 36; i++) {
      if (i % 12 === 0) yield
      const off = (i + 1 >> 1) * (i % 2 ? 1 : -1), h = view + off * Math.PI / 18
      const x = start.x - d * Math.sin(h), z = start.z - d * Math.cos(h)
      let top = Math.max(sea, height(x, z)), land = +(height(x, z) >= sea)
      for (let k = 0; k < 8; k++) {
        const y = height(x + 9 * Math.cos(k * turn / 8), z + 9 * Math.sin(k * turn / 8))
        top = Math.max(top, y)
        land += +(y >= sea)
      }
      // Straight ahead before aside, and sea before sand.
      let cost = Math.abs(off) + Math.abs(d - 30) / 9 + 2 * land / 9
      if (cost >= least || tall.overlaps(x, z, skySweep + 1) || !clear(x, z, skySweep + 1)) continue
      // The lowest of them passes a metre and a half over the leaves. They fly as high as a phone held upright still
      // shows them, for there they stand before the sky and not before palms, but not over its upper edge: the
      // highest about 30 degrees up from a camera 9 m behind the car.
      const y = Math.max(top, from + .6 * (d + 9) - skyHeights[1], crown(x, z, skySweep + 1) + 1.5 - skyHeights[0])
      cost += Math.max(0, y - top) / 9 + Math.max(0, y + skyHeights[1] - from - .6 * (d + 9))
      if (cost >= least) continue
      least = cost
      best = { x: wrapCoord(x, size), y, z: wrapCoord(z, size), facing: h }
    }
    return best ?? { ...lagoon, y: sea, facing: view }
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
  const rise2 = (cell * Math.tan(Math.PI / 30)) ** 2
  function* scan(room: number, top: number, limit: number): Generator<void, Shore | undefined> {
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
          if (y < high + room || y >= sea + top || (u - h) ** 2 + (v - h) ** 2 > rise2) continue
          const x = (col + 1 / 3) * cell - size / 2, z = (row + 1 / 3) * cell - size / 2
          if (!open(x, z, 2)) continue
          // An inland plateau can have thousands of level spots but no lagoon.
          if (++tried > 96) return
          yield
          const dancers = beach(x, z, room, top)
          if (!dancers) continue
          const { pair, park, a } = dancers, nest = terns(x, z, park)
          if (!nest) continue
          const pairs = yield* company(x, z, a, pair, park, nest.perch)
          return { pair, pairs, park, ...nest, sky: yield* airspace(nest.lagoon), sea }
        }
      }
    }
  }
  // Bare sand near the arrival, just over the highest wave. Failing that any level ground over the beach.
  const half = Math.round(n / 2)
  const shore = (yield* scan(.05, bare, Math.min(half, Math.round(strand / cell)))) ?? (yield* scan(2, 5, half))
  if (shore) { around.set(shore, air); trees.set(shore, crown) }
  return shore
}
