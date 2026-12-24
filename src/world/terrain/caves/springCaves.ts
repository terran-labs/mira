/**
 * Springs placed in the world (#819): each river that starts on a hill is given that hill's own
 * cave. The hill is shaped (springHead.ts), the cave solved from it (springSolve.ts), and the river
 * made to start at its door. Runs on planned rivers, before any bed is cut.
 *
 * Pure TypeScript with no Three.js or Rapier imports: workers, tests and the server agree.
 */
import { type TerrainData, SPAWN_BLEND_RADIUS } from '../generate'
import { smoothstep } from '../noise'
import { HeightSampler } from '../sampler'
import type { CavernPlacement } from './cavernShape'
import { HEAD_REACH, type SpringHead, shapeHead } from './springHead'
import { type SolvedCave, type SpringSite, clearBench, openSpring, solvedFloorAt, solvedRockAt, springSeed, springSites } from './springSolve'

interface PlannedRiver { pts: { x: number; z: number }[]; overflow?: boolean; headwater?: number; headGrown?: number; headSurface?: number }

/** How much of its full self a stream is as it leaves its pool. */
const LEAVES = 0.3
/** Ground sampled further apart than this, metres, is a picture of a world and not one to drive. */
export const COARSE = 8
const NO_GROUND = { ix0: 0, iz0: 0, nx: 0, nz: 0, heights: new Float32Array(0), volcanic: new Float32Array(0) }

/**
 * Give every planned river that can have one its cave, in place. Returns the rivers that got one.
 * `taken` is how far the nearest thing already built stands, in a world whose rivers are laid again.
 */
export function openSprings<T extends PlannedRiver>(data: TerrainData, plans: readonly T[], roadClear: number, grow: number, taken: (x: number, z: number) => number = () => Infinity): Set<T> {
  const opened = new Set<T>()
  // A planet's map in the lobby is this same ground sampled every 16 m: no cave would show, and each takes a phone a while.
  if (!data.settings.caves || data.cell > COARSE) return opened
  const { cell, resolution: n, size, roadDist, heights } = data, half = size / 2
  const ground = new HeightSampler(data), heightAt = (x: number, z: number) => ground.heightAt(x, z)
  const lake = data.lava.lake
  const springs: { x: number; z: number }[] = []
  for (const [river, plan] of plans.entries()) {
    if (plan.overflow || plan.pts.length < 6) continue
    const others = Float64Array.from(plans.flatMap(o => o === plan ? [] : o.pts.flatMap(p => [p.x, p.z])))
    /** How far the nearest thing a hill may not be shaped under is, metres past where it must stay untouched. */
    const room = (x: number, z: number): number => {
      const i = Math.round((z + half) / cell) * n + Math.round((x + half) / cell)
      let least = Math.min(roadDist[i] - roadClear, taken(x, z))
      if (lake) least = Math.min(least, Math.sqrt((x - lake.x) ** 2 + (z - lake.z) ** 2) - lake.radius - 24)
      for (const s of data.layout.spawns) least = Math.min(least, Math.sqrt((x - s.x) ** 2 + (z - s.z) ** 2) - SPAWN_BLEND_RADIUS - 10)
      let near = Infinity
      for (let k = 0; k < others.length; k += 2) {
        const dx = x - others[k], dz = z - others[k + 1], d = dx * dx + dz * dz
        if (d < near) near = d
      }
      least = Math.min(least, Math.sqrt(near) - 14)
      // Another spring's hill is its own.
      for (const p of springs) least = Math.min(least, Math.sqrt((x - p.x) ** 2 + (z - p.z) ** 2) - HEAD_REACH)
      return least
    }
    const clear = (x: number, z: number): boolean => Math.max(Math.abs(x), Math.abs(z)) < half - HEAD_REACH - 2 * cell
      && room(x, z) > 12
    const sites = springSites(plan.pts, heightAt, springSeed(data.seed, river), clear)
    const found = openSpring(sites, site => shapeHead(site, heightAt, { cell, half }, (x, z) => smoothstep(18, 0, room(x, z)), plan.pts.slice(site.at)))
    if (!found) continue
    const { head, cave } = found, { site } = head
    for (let b = 0; b < head.wide; b++) heights.set(head.heights.subarray(b * head.wide, (b + 1) * head.wide), (head.iz + b) * n + head.ix)
    springs.push(plan.pts[site.at])
    plan.pts = [{ x: site.x, z: site.z }, ...head.course, ...plan.pts.slice(site.at)]
    plan.headSurface = cave.water
    plan.headGrown = LEAVES
    let length = 0
    for (let i = 1; i < plan.pts.length; i++) length += Math.sqrt((plan.pts[i].x - plan.pts[i - 1].x) ** 2 + (plan.pts[i].z - plan.pts[i - 1].z) ** 2)
    plan.headwater = Math.min(length * 0.6, grow)
    ;(data.caverns ??= []).push(springCavern(head, cave))
    opened.add(plan)
  }
  clearBench()
  return opened
}

/** The record the rest of the game knows a cave by. Its tunnel and chamber only bound the solved rock. */
function springCavern(head: SpringHead<SpringSite>, cave: SolvedCave): CavernPlacement {
  const { site } = head, { inX, inZ } = site, { mouth } = cave
  const centreX = cave.x + (cave.nx - 1) / 2, centreZ = cave.z + (cave.nz - 1) / 2
  const along = (x: number, z: number) => (x - site.x) * inX + (z - site.z) * inZ
  const length = Math.max(8, along(cave.pool.x, cave.pool.z))
  return {
    x: site.x, z: site.z, y: cave.lip, dirX: inX, dirZ: inZ, length, bend: 0,
    tunnelHalf: Math.max(3, Math.min(8, mouth.half)), tunnelHeight: Math.max(4, Math.min(9, mouth.height)),
    chamberLong: Math.max(6, along(cave.feeder.x, cave.feeder.z) - length), chamberWide: 10, chamberHeight: cave.top - cave.lip,
    // Never behind its pool: a door that faces sideways has its middle deeper in than the water.
    portal: Math.max(0, Math.min(along(mouth.x, mouth.z), along(cave.pool.x, cave.pool.z) - 4)), apron: 4,
    centreX, centreZ, clearRadius: Math.sqrt(cave.nx * cave.nx + cave.nz * cave.nz) / 2,
    seed: site.seed, ground: NO_GROUND, kind: 'spring-outlet', solved: cave,
    mouths: [{ x: mouth.x, y: cave.lip, z: mouth.z, outX: -inX, outZ: -inZ, half: mouth.half, height: mouth.height }],
  }
}

/** The cave whose pool lies under (x, z), if any. */
export function springPoolAt(caverns: readonly CavernPlacement[], x: number, z: number): { surface: number; floor: number } | undefined {
  for (const { solved: c } of caverns) {
    if (!c || x < c.x || z < c.z || x > c.x + c.nx - 1 || z > c.z + c.nz - 1 || !(solvedRockAt(c, x, c.water - 0.05, z) < 0)) continue
    const floor = solvedFloorAt(c, x, z, c.water - 0.05)
    if (floor !== undefined) return { surface: c.water, floor }
  }
  return undefined
}

/** The bed under the pool's own water, out to its shore and to the door, where the stream's begins. */
export function springPoolBed(cavern: CavernPlacement, x: number, z: number): number | undefined {
  const c = cavern.solved
  if (!c || springPoolShare(cavern, x, z) <= 0 || !(solvedRockAt(c, x, c.water - 0.05, z) < 0)) return undefined
  return solvedFloorAt(c, x, z, c.water - 0.05)
}

/**
 * How much of the pool's water is there to see, 0 to 1. On the stream's way out it thins over the last
 * few metres as the stream takes it over: cut off whole it would end in the air as a slab. Everywhere
 * else the rock holds it in (springSolve.ts hold), and it stands to its shore, however far to one side.
 */
export function springPoolShare(cavern: CavernPlacement, x: number, z: number): number {
  const along = (x - cavern.x) * cavern.dirX + (z - cavern.z) * cavern.dirZ, side = Math.abs((z - cavern.z) * cavern.dirX - (x - cavern.x) * cavern.dirZ)
  return 1 - (1 - smoothstep(-1.4, 2, along)) * smoothstep(7, 4, side)
}
