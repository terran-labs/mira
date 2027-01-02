import { wrapCoord, wrapDelta } from '../../../../shared/wrap'
import { drain, type SliceStep } from '../../../core/sliced'
import { ALPINE_CROWN_RADIUS } from '../../terrain/alpineCanopy'
import { CONIFER_VARIANTS, coniferVariant, plantedConiferVariant } from '../../terrain/conifers/coniferVariants'
import { forestKindsPlanted, forestOccupancy, SPECIES, TREE_STRIDE } from '../../terrain/forest'
import { freshwaterLakesOf } from '../../terrain/forestLayout'
import { sierraBasinFrame } from '../../terrain/glacialBasinFrame'
import { lavaSurfaceAt } from '../../terrain/lava'
import { hash2 } from '../../terrain/noise'
import { materializationPointOf } from '../../terrain/spawn'
import { ROAD_FLAT_HALF } from '../../terrain/roadConstants'
import { SceneryOccupancy } from '../../terrain/sceneryOccupancy'
import { usesGlacialBasinPasses } from '../../terrain/worldTraits'
import { plantClearance } from '../plantClearance'
import type { WorldFaunaContext } from '../worldFauna'

export interface Point { x: number; z: number }
export interface Site extends Point { dx: number; dz: number }
export interface Grove extends Site { tree: Point; play: number }
export interface Meadow extends Site { water: number; shore: number[]; browse: boolean }
export interface ValleySites { elk: Meadow | undefined; bears: Grove | undefined }
/** Half the gap between the cubs as they play, then when they make room for their mother. */
export const cubLane = { together: .61, apart: 1.68 }
export type Habitat = Pick<WorldFaunaContext, 'data' | 'sampler' | 'clear' | 'plants'>

export function at(site: Site, along: number, side = 0): Point {
  return { x: site.x + site.dx * along - site.dz * side, z: site.z + site.dz * along + site.dx * side }
}

// The adults stand abreast in the meadow. On the way to the lake the
// four use one narrow track, then fan out to their own strip of shore.
export const meadowStart = [13, 13, 16.75, 21.25]
const lakeSide = [-3.2, 3.2, -1, 1]
export function lane(i: number, x: number, end: number) {
  const f = Math.max(0, Math.min(1, (x - 9) / (meadowStart[i] - 9)))
  const g = Math.max(0, Math.min(1, (7 - x) / (7 - Math.max(3, end))))
  const side = i < 2 ? (i ? 2 : -2) : 0
  return side * f * f * (3 - 2 * f) + lakeSide[i] * g * g * (3 - 2 * g)
}

// Rational parameterisation of a circle. The last point of a lap is exactly
// the first point, including on browsers with different trig libraries.
export function circle(fraction: number) {
  const turn = fraction * 4, quarter = Math.floor(turn), t = turn - quarter
  const x = (1 - t * t) / (1 + t * t), z = 2 * t / (1 + t * t)
  switch (quarter & 3) {
    case 0: return { x, z }
    case 1: return { x: -z, z: x }
    case 2: return { x: -x, z: -z }
    default: return { x: z, z: -x }
  }
}

export const valley = (ctx: Habitat, includeBears: boolean) => drain(valleySteps(ctx, includeBears))

/** `valley`, a few shores or trees at a time: the whole search holds a frame for a tenth of a second on a fast computer (#1580). */
export function* valleySteps(ctx: Habitat, includeBears: boolean): Generator<SliceStep, ValleySites> {
  const { data, sampler } = ctx
  const { seed, size, layout, trees, cell, resolution } = data
  const ground = (p: Point) => sampler.heightAt(p.x, p.z)
  const dist2 = (a: Point, b: Point) => {
    const x = wrapDelta(a.x, b.x, size), z = wrapDelta(a.z, b.z, size)
    return x * x + z * z
  }
  const lakes = freshwaterLakesOf(data).slice().sort((a, b) => Number(b.primary) - Number(a.primary))
  const basin = usesGlacialBasinPasses(data) ? sierraBasinFrame(data) : undefined
  if (basin) lakes.push({ ...basin.lake.centre, radius: basin.lake.radius, elevation: 0, primary: true, id: 'basin' })
  const forest = forestOccupancy(data)
  const clear = (x: number, z: number, r: number) => !forest.overlaps(x, z, r) && (ctx.clear?.(x, z, r) ?? true)
  const pad = materializationPointOf(sampler)
  const index = (x: number) => Math.round((wrapCoord(x, size) + size * .5) / cell)
  function safe(p: Point, r: number, water: number) {
    const y = ground(p)
    if (!(y >= water && y >= lavaSurfaceAt(data.lava, wrapCoord(p.x, size), wrapCoord(p.z, size), -Infinity))) return false
    for (const lake of lakes) if (y < lake.elevation && dist2(p, lake) < lake.radius * lake.radius) return false
    const road = data.roadDist[index(p.z) * resolution + index(p.x)]
    if (!(road > ROAD_FLAT_HALF + cell * .71 + r)) return false
    for (const sp of layout.spawns) if (dist2(p, sp) < (26 + r) ** 2) return false
    for (const b of data.spaceBases ?? []) {
      if (dist2(p, b) < (r + Math.max(b.footprintRadius, b.plinthRadius, b.gradeRadius ?? 0)) ** 2) return false
    }
    return true
  }
  // The bears come right up to their own tree to rub against it. The
  // turning space at both ends must also be outside the elk's detours.
  const plants = includeBears && ctx.plants?.length ? plantClearance(size, ctx.plants, 'trunkRadius') : undefined
  function walkable(s: Site, from: number, end: number, width: number, water: number, slope: number) {
    for (let d = from; d <= end; d++) {
      for (let j = -width; j <= width; j++) {
        const p = at(s, d, j), y = ground(p)
        if (!safe(p, 1.6, water)) return false
        // The broad forest exclusion disc includes the rubbing tree's
        // branches. Right at the bark use its actual stem instead.
        if ((d >= 2 || Math.abs(j) >= 2) && !clear(p.x, p.z, .79)) return false
        if (plants && !plants.circle(p.x, p.z, .78)) return false
        if (d < end && Math.abs(y - ground(at(s, d + 1, j))) > slope) return false
        if (j < width && Math.abs(y - ground(at(s, d, j + 1))) > slope) return false
      }
    }
    return true
  }

  function approach(s: Site, slope: number, water: number, browse: boolean): Meadow | undefined {
    // Test the calves' running circle and the space for turns at either end.
    // Requiring the same nine metre clearing along the single file track
    // discarded whole lakes for a trunk far from any hoof.
    if (!safe(at(s, 1), 2, water) || !safe(at(s, 16), 3, water)) return
    const shore: number[] = []
    for (let i = 0; i < 4; i++) {
      const side = lakeSide[i], adult = i < 2
      let d = 0
      if (!browse) {
        d = -2
        while (d <= 2 && ground(at(s, d, side)) <= water) d += .125
        if (d > 2 || d === -2) return
      }
      const end = d + (adult ? .96 : .58), start = meadowStart[i]
      const step = (start - end) / 80
      let previous = at(s, end, side), last = ground(previous)
      for (let k = 0; k <= 80; k++) {
        const x = end + step * k, p = at(s, x, lane(i, x, end))
        const r = k === 0 || k === 80 ? (adult ? 1.68 : 1.07) : (adult ? .91 : .69)
        if (!safe(p, 1.6, water) || !clear(p.x, p.z, r)) return
        const y = ground(p), dx = p.x - previous.x, dz = p.z - previous.z
        if (k && Math.abs(y - last) > slope * Math.sqrt(dx * dx + dz * dz)) return
        previous = p
        last = y
      }
      shore.push(end)
    }
    // The calves run opposite sides of one circle. Test its swept path.
    for (let j = 0; j < 64; j++) {
      const dir = circle(j / 64), p = at(s, 19 + 2.25 * dir.x, 2.25 * dir.z)
      if (!safe(p, 1.2, water) || !clear(p.x, p.z, .94)) return
      const across = at(s, 19 + 2.9 * dir.x, 2.9 * dir.z)
      if (Math.abs(ground(p) - ground(across)) > slope * .65) return
    }
    return { ...s, water, shore, browse }
  }

  // Prefer open ground on several sides. A track can be clear yet leave
  // visitors nowhere dry and level to stop between the lake and the forest.
  function openness(s: Site, water: number) {
    const home = at(s, 13)
    let open = 0
    for (let k = 0; k < 20; k++) {
      const direction = circle(k / 20)
      for (const r of [12, 21, 31]) {
        const p = { x: home.x + r * direction.x, z: home.z + r * direction.z }
        const y = ground(p)
        if (y < water || !clear(p.x, p.z, 3.1)) continue
        const along = { ...p, dx: direction.x, dz: direction.z }
        if ([at(along, 3), at(along, -3), at(along, 0, 3), at(along, 0, -3)]
          .every(q => ground(q) >= water && Math.abs(ground(q) - y) < 1)) open++
      }
    }
    return open
  }

  function* meadow(): Generator<SliceStep, Meadow | undefined> {
    let best: Meadow | undefined, space = -1, tried = 0
    // If every wet edge is blocked, graze on the bench above the lake.
    // A driver should still find the family in a steep or wooded valley.
    const samples = 256
    for (const rise of [0, 7, 18]) {
      if (best) break
      for (const lake of lakes) {
        const water = lake.elevation
        let choices = 0
        const banks: Site[] = []
        for (let i = 0; i < samples; i++) {
          const { x: dx, z: dz } = circle(i / samples)
          const ray = { x: lake.x, z: lake.z, dx, dz }
          let hi = lake.radius * 1.3 + 5
          if (ground(at(ray, hi)) <= water) continue
          let lo = 0
          for (let k = 0; k < 12; k++) {
            const mid = .5 * (lo + hi)
            if (ground(at(ray, mid)) > water) hi = mid
            else lo = mid
          }
          banks.push({ ...at(ray, hi + rise), dx, dz })
        }
        yield
        banks.sort((a, b) => dist2(a, pad) - dist2(b, pad))
        // Try the normal first. A shallow diagonal can pass between two
        // stands of trees even when a straight walk from the shore cannot.
        shore: for (const turn of [0, 1, -1, 2, -2]) {
          const { x, z } = circle(Math.abs(turn) / 48), side = turn < 0 ? -z : z
          for (const s of banks) {
            if (++tried % 8 === 0) yield
            const found = approach({ ...s,
              dx: s.dx * x - s.dz * side,
              dz: s.dz * x + s.dx * side,
            }, .38, water, rise > 0)
            if (!found) continue
            const score = openness(found, water)
            if (score > space) {
              best = found
              space = score
            }
            // Visit more than the first lake, which can lie in a ravine.
            if (++choices === 8) break shore
          }
        }
      }
    }
    return best
  }

  function* grove(bank?: Site): Generator<SliceStep, Grove | undefined> {
    const high: number[] = [], low: number[] = []
    const trunk = (i: number) => ({ x: trees[i], z: trees[i + 2] })
    // Use the planting's original slot, just as the renderer does. A tall
    // hemlock can still have needles right down to the grass.
    const variant = forestKindsPlanted(data) ? plantedConiferVariant : coniferVariant
    const crowns = new SceneryOccupancy(size)
    for (let i = 0; i < trees.length; i += TREE_STRIDE) {
      crowns.register({ ...trunk(i), radius: trees[i + 3] * ALPINE_CROWN_RADIUS, clearance: 3, category: 'crown' })
      const kind = trees[i + 4]
      if (kind === SPECIES.alpinePine) { high.push(i); continue }
      if (kind !== SPECIES.alpineFir && kind !== SPECIES.alpineHemlock && kind !== SPECIES.conifer) continue
      const slot = i / TREE_STRIDE
      const hash = hash2(data.treeOriginalSlots?.[slot] ?? slot, 7, seed)
      const form = CONIFER_VARIANTS[variant(kind === SPECIES.alpineHemlock ? 'pine' : 'fir', trees[i + 3], hash >>> 20)].form
      if (form === 'old' || form === 'sierraPine') high.push(i)
      else low.push(i)
    }
    const home = bank ? at(bank, 14) : pad
    const trunks = [high, low]
    for (const list of trunks) list.sort((a, b) => dist2(home, trunk(a)) - dist2(home, trunk(b)))
    const water = basin ? .25 : -Infinity
    yield
    let tried = 0
    // The cubs play just beyond the den. Leave three metres of grass
    // between them and the edge of every crown, including their own tree.
    for (const list of trunks) for (const slope of [.16, .29]) for (const i of list) {
      if (++tried % 32 === 0) yield
      const tree = trunk(i)
      const scale = trees[i + 3], bark = .71 + scale * .44
      const play = Math.max(10.35, scale * ALPINE_CROWN_RADIUS + 3.2 - bark)
      if (scale < 1 || play > 12) continue
      if (!safe(tree, 3, water) || (bank && dist2(tree, home) < 18 * 18)) continue
      const open = (p: Point, gap = 0) => crowns.candidates(p.x, p.z).every(n =>
        (!gap && n.x === tree.x && n.z === tree.z) || dist2(p, n) >= (n.radius + gap) ** 2)
      const planted = data.archTreeRows ? data.archTreeRows[i / TREE_STRIDE] * TREE_STRIDE : i
      for (let j = 0; j < 12; j++) {
        const dir = circle(((hash2(planted, 7, seed) % 12) + j) / 12)
        const axis = { ...tree, dx: dir.x, dz: dir.z }
        const s = { ...axis, ...at(axis, bark) }
        if (bank && dist2(at(s, 10), home) < 15 * 15) continue
        if (!open(s) || !open(at(s, 4)) || !open(at(s, 10))) continue
        if (![-1, 1].every(side => open(at(s, 8, side * 2)) &&
          open(at(s, play, side * cubLane.together), 3) && open(at(s, play, side * cubLane.apart), 3))) continue
        if (walkable(s, 0, 12, 2, water, slope)) return { ...s, tree, play }
      }
    }
  }
  const elk = yield* meadow()
  yield
  return { elk, bears: includeBears ? yield* grove(elk) : undefined }
}
