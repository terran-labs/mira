import { wrapCoord, wrapDelta } from '../../../../shared/wrap'
import { ALPINE_CROWN_RADIUS } from '../../terrain/alpineCanopy'
import { forestOccupancy, SPECIES, TREE_STRIDE } from '../../terrain/forest'
import { freshwaterLakesOf } from '../../terrain/forestLayout'
import { sierraBasinFrame } from '../../terrain/glacialBasinFrame'
import { lavaSurfaceAt } from '../../terrain/lava'
import { hash2 } from '../../terrain/noise'
import { materializationPointOf } from '../../terrain/spawn'
import { ROAD_FLAT_HALF } from '../../terrain/roadConstants'
import { usesGlacialBasinPasses } from '../../terrain/worldTraits'
import type { WorldFaunaContext } from '../worldFauna'

export interface Point { x: number; z: number }
export interface Site extends Point { dx: number; dz: number }
export type Habitat = Pick<WorldFaunaContext, 'data' | 'sampler' | 'clear'>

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

export function valley(ctx: Habitat, includeBears: boolean) {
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
  // Test the complete strip used by the family, including the play area.
  function walkable(s: Site, from: number, end: number, width: number, water: number, slope: number, tree = false) {
    for (let d = from; d <= end; d++) {
      for (let j = -width; j <= width; j++) {
        const p = at(s, d, j), y = ground(p)
        if (!safe(p, 1.6, water)) return false
        if ((!tree || d >= 2 || Math.abs(j) >= 2) && !clear(p.x, p.z, tree ? .79 : 1.03)) return false
        if (d < end && Math.abs(y - ground(at(s, d + 1, j))) > slope) return false
        if (j < width && Math.abs(y - ground(at(s, d, j + 1))) > slope) return false
      }
    }
    return true
  }

  function approach(s: Site, slope: number, water: number) {
    // Test the calves' running circle and the space for turns at either end.
    // Requiring the same nine metre clearing along the single file track
    // discarded whole lakes for a trunk far from any hoof.
    if (!safe(at(s, 1), 2, water) || !safe(at(s, 16), 3, water)) return
    const shore: number[] = []
    for (let i = 0; i < 4; i++) {
      const side = lakeSide[i], adult = i < 2
      let d = -2
      while (d <= 2 && ground(at(s, d, side)) <= water) d += .125
      if (d > 2 || d === -2) return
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
    if (!walkable(s, 16, 22, 3, water, slope)) return
    return { ...s, water, shore }
  }

  function meadow() {
    for (const lake of lakes) {
      const water = lake.elevation
      const banks: Site[] = []
      for (let i = 0; i < 256; i++) {
        const { x: dx, z: dz } = circle(i / 256)
        const ray = { x: lake.x, z: lake.z, dx, dz }
        let hi = lake.radius * 1.3 + 5
        if (ground(at(ray, hi)) <= water) continue
        let lo = 0
        for (let k = 0; k < 12; k++) {
          const mid = .5 * (lo + hi)
          if (ground(at(ray, mid)) > water) hi = mid
          else lo = mid
        }
        banks.push({ ...at(ray, hi), dx, dz })
      }
      banks.sort((a, b) => dist2(a, pad) - dist2(b, pad))
      // Try the normal first. A shallow diagonal can pass between two
      // stands of trees even when a straight walk from the shore cannot.
      for (const slope of [.23, .38]) for (const turn of [0, 1, -1, 2, -2]) {
        const direction = circle(turn / 40)
        for (const s of banks) {
          const mouth = approach({ ...s,
            dx: s.dx * direction.x - s.dz * direction.z,
            dz: s.dz * direction.x + s.dx * direction.z,
          }, slope, water)
          if (mouth) return mouth
        }
      }
    }
  }

  function grove(bank?: Site) {
    const trunks: number[] = []
    const trunk = (i: number) => ({ x: trees[i], z: trees[i + 2] })
    for (let i = 0; i < trees.length; i += TREE_STRIDE) {
      const kind = trees[i + 4]
      if (kind === SPECIES.alpineFir || kind === SPECIES.alpineHemlock || kind === SPECIES.conifer) trunks.push(i)
    }
    const home = bank ? at(bank, 14) : pad
    trunks.sort((a, b) => dist2(home, trunk(a)) - dist2(home, trunk(b)))
    // Fir boughs droop almost to the grass, so a family under a neighbour's crown is never seen.
    // Ask for open sky where they dig and play, and only the rubbing tree over the walk there.
    const covered = (p: Point, own: number) => trunks.some(i => i !== own &&
      dist2(p, trunk(i)) < (trees[i + 3] * ALPINE_CROWN_RADIUS) ** 2)
    const open = (s: Site, own: number) => {
      for (const d of [0, 4]) if (covered(at(s, d), own)) return false
      for (const d of [8, 10, 12]) for (const side of [-2, 2]) if (covered(at(s, d, side), -1)) return false
      return true
    }
    const water = basin ? .25 : -Infinity
    // A tall tree also lifts its lowest boughs clear of a bear on her hind legs.
    for (const clearing of [true, false]) for (const slope of [.16, .29]) for (const i of trunks) {
      const tree = trunk(i)
      if (clearing && trees[i + 3] < 1.1) continue
      if (!safe(tree, 3, water) || (bank && dist2(tree, home) < 18 * 18)) continue
      for (let j = 0; j < 12; j++) {
        const dir = circle(((hash2(i, 7, seed) % 12) + j) / 12)
        const axis = { ...tree, dx: dir.x, dz: dir.z }
        const s = { ...axis, ...at(axis, .71 + trees[i + 3] * .44) }
        if (bank && dist2(at(s, 10), home) < 15 * 15) continue
        if (walkable(s, 0, 12, 2, water, slope, true) && (!clearing || open(s, i))) return { ...s, tree }
      }
    }
  }
  const elk = meadow()
  return { elk, bears: includeBears ? grove(elk) : undefined }
}
