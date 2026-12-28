import { MathUtils, Vector3 } from 'three/webgpu'
import { wrapDistance } from '../../../../shared/wrap'
import type { SliceStep } from '../../../core/sliced'
import type { GrottoSite } from '../../terrain/Grottos'
import { GROTTO_BUILD, GROTTO_HEIGHT } from '../../terrain/grottoShapes'
import { grottoSpeciesFor } from '../../terrain/grottoSpecies'
import { hash2 } from '../../terrain/noise'

type Height = (x: number, z: number) => number
export type Clear = (x: number, z: number, radius: number) => boolean
type Point = { x: number; z: number }
export interface Approach {
  size: number
  arrival: Point
  roads: readonly { points: readonly Point[] }[]
}
const { hypot, abs } = Math

// A driver can cover more ground on a road than between trunks. Count
// the last stretch across the marsh at full distance and the drive from
// the arrival at a fifth. A nearby grove can also be reached directly.
function driveCost(site: Point, world?: Approach) {
  if (!world) return 0
  const distanceTo = (p: Point) => wrapDistance(site.x, site.z, p.x, p.z, world.size)
  const direct = distanceTo(world.arrival)
  let offRoad = direct
  for (const road of world.roads) for (const p of road.points) offRoad = Math.min(offRoad, distanceTo(p))
  return Math.min(direct, offRoad + direct * .2)
}

function distance(p: Point, a: Point, b: Point) {
  const dx = b.x - a.x, dz = b.z - a.z
  const t = MathUtils.clamp(((p.x - a.x) * dx + (p.z - a.z) * dz) / (dx * dx + dz * dz), 0, 1)
  return hypot(p.x - a.x - t * dx, p.z - a.z - t * dz)
}

/** The study needs a way in from outside the stand and a view across
 * both caps. Allow the stock Buggy's half beam and half length, with
 * room beyond its tyres. This is a place to stop, never a spawn point. */
const halfBeam = 1.6, halfLength = 2.35

/** Two caps to work, where a driver stops to watch, and the way in. */
export type GardenSpot = ReturnType<typeof chooseGardenSteps> extends Generator<unknown, infer S> ? NonNullable<S> : never

export function* chooseGardenSteps(seed: number, look: number, sites: readonly GrottoSite[],
  ground: Height, water: Height, clear: Clear = () => true, world?: Approach) {
  const dry = (x: number, z: number) => {
    const h = ground(x, z), wet = water(x, z)
    return Number.isFinite(wet) && h <= wet ? NaN : h
  }
  // Sample the whole approach, including both ends and both wheel tracks.
  function canDrive(nose: Point, entry: Point, vx: number, vz: number) {
    const steps = Math.ceil(hypot(entry.x - nose.x, entry.z - nose.z))
    let last = ground(nose.x, nose.z)
    for (let i = 0; i <= steps; i++) {
      const x = MathUtils.lerp(nose.x, entry.x, i / steps), z = MathUtils.lerp(nose.z, entry.z, i / steps)
      const y = dry(x, z)
      const left = dry(x + vz * halfBeam, z - vx * halfBeam)
      const right = dry(x - vz * halfBeam, z + vx * halfBeam)
      if (!Number.isFinite(y + left + right) || !clear(x, z, halfBeam + .1)) return false
      if (abs(y - last) >= .38 || abs(y - left) >= .56 || abs(y - right) >= .56) return false
      last = y
    }
    return true
  }
  function canSee(eye: Vector3, p: Point, top: number) {
    for (let i = 1; i < 8; i++) {
      const x = MathUtils.lerp(eye.x, p.x, i / 8), z = MathUtils.lerp(eye.z, p.z, i / 8)
      if (ground(x, z) >= MathUtils.lerp(eye.y, top, i / 8) - .16 || !clear(x, z, .35)) return false
    }
    return true
  }
  // Start at the world's arrival, independent of each visitor's
  // current position or quality setting. Break ties with the seed.
  const order = sites.map(site => ({ site, cost: driveCost(site, world), rank: hash2(Math.round(site.x), Math.round(site.z), seed) }))
  order.sort((a, b) => a.cost - b.cost || a.rank - b.rank)
  // Prefer the broad clearings. In a dense ring look for a glade
  // immediately behind two neighbours instead. The driver needs the
  // same room in both cases. No mushroom moves or changes species.
  for (const { site } of order) for (const glade of [false, true]) {
    yield undefined as SliceStep
    const kind = grottoSpeciesFor(site.species, look)
    const stems = site.plants.map(p => ({
      p, top: p.y + GROTTO_HEIGHT * p.scale * kind.tall,
      radius: GROTTO_BUILD[site.style].cap * p.scale * kind.girth * 1.22,
    }))
    const pairs = []
    for (const [i, a] of stems.entries()) for (const b of stems.slice(i + 1)) {
      const length = hypot(b.p.x - a.p.x, b.p.z - a.p.z)
      if (length < (glade ? 2.9 : 3.5) || length > 9 || abs(a.top - b.top) > (glade ? 1.35 : .85)) continue
      if (Math.max(a.top - a.p.y, b.top - b.p.y) > (glade ? 4.1 : 3.6)) continue
      const neighbours = stems.filter(s => s !== a && s !== b)
      if (neighbours.some(s => distance(s.p, a.p, b.p) < s.radius + (glade ? .95 : 1.5))) continue
      const score = (a.p.scale + b.p.scale) * 3 + abs(a.top - b.top) + abs(length - 5) * .45
      pairs.push({ a, b, neighbours, length, score })
    }
    for (const { a, b, neighbours, length } of pairs.sort((a, b) => a.score - b.score)) {
      const cx = (a.p.x + b.p.x) / 2, cz = (a.p.z + b.p.z) / 2
      for (const sign of [1, -1]) {
        const hx = sign * (a.p.z - b.p.z) / length, hz = sign * (b.p.x - a.p.x) / length
        if (glade) {
          const left = { x: a.p.x - .72 * hx, z: a.p.z - .72 * hz }
          const right = { x: b.p.x - .72 * hx, z: b.p.z - .72 * hz }
          if (neighbours.some(s => distance(s.p, left, right) < s.radius + 1.15)) continue
        }
        // Check the whole strip swept by both bells, including their passing side.
        let safe = true
        for (let i = 0; safe && i <= Math.ceil(length); i++) {
          const u = i / Math.ceil(length)
          const x = MathUtils.lerp(a.p.x, b.p.x, u), z = MathUtils.lerp(a.p.z, b.p.z, u)
          const low = Math.min(a.top, b.top)
          safe = dry(x - hx, z - hz) < low - .8 && clear(x - hx, z - hz, 2.12)
        }
        if (!safe) continue

        // Look for an oblique entrance if trees block the straight line.
        for (const angle of [0, .42, -.42, .72, -.72]) {
          const vx = hx * Math.cos(angle) + hz * Math.sin(angle)
          const vz = hz * Math.cos(angle) - hx * Math.sin(angle)
          const at = (d: number) => ({ x: cx + vx * d, z: cz + vz * d })
          const entry = at(16)
          for (const range of [6 + .3 * length, 5.5, 4.5]) {
            const stop = at(range), nose = at(range - halfLength)
            if (hypot(stop.x - site.x, stop.z - site.z) > (glade ? 14 : 12)) continue
            if (stems.some(s => distance(s.p, nose, entry) < s.radius + halfBeam)) continue
            if (neighbours.some(s => distance(s.p, stop, a.p) < s.radius || distance(s.p, stop, b.p) < s.radius)) continue

            if (!canDrive(nose, entry, vx, vz)) continue
            const eye = new Vector3(stop.x, ground(stop.x, stop.z) + 1.45, stop.z)
            if (!canSee(eye, a.p, a.top) || !canSee(eye, b.p, b.top)) continue
            return { site, plants: sign > 0 ? [a.p, b.p] : [b.p, a.p], eye, entry, neighbours }
          }
        }
      }
    }
  }
}
