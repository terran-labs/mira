import { wrapCoord, wrapDelta } from '../../../../shared/wrap'
import { ALPINE_CROWN_RADIUS } from '../../terrain/alpineCanopy'
import { forestOccupancy, SPECIES, TREE_STRIDE } from '../../terrain/forest'
import { freshwaterLakesOf } from '../../terrain/forestLayout'
import { sierraBasinFrame } from '../../terrain/glacialBasinFrame'
import { lavaSurfaceAt } from '../../terrain/lava'
import { hash2 } from '../../terrain/noise'
import { ROAD_FLAT_HALF } from '../../terrain/roadConstants'
import { usesGlacialBasinPasses } from '../../terrain/worldTraits'
import type { WorldFaunaContext } from '../worldFauna'

export interface Point { x: number; z: number }
export interface Site extends Point { dx: number; dz: number }
export type Habitat = Pick<WorldFaunaContext, 'data' | 'sampler' | 'clear' | 'arrival'>
/** A black bear from its nose to its tail, metres: as tall again on its hind legs. */
export const BLACK_BEAR_SIZE = 1.9

export function at(site: Site, along: number, side = 0): Point {
  return { x: site.x + site.dx * along - site.dz * side, z: site.z + site.dz * along + site.dx * side }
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

export function valley(ctx: Habitat) {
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
  const clear = ctx.clear ?? ((x, z, r) => !forest.overlaps(x, z, r))
  const pad = layout.spawns[0] ?? { x: 0, z: 0 }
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
        if ((!tree || d >= 2 || Math.abs(j) >= 2) && !clear(p.x, p.z, .79)) return false
        if (d < end && Math.abs(y - ground(at(s, d + 1, j))) > slope) return false
        if (j < width && Math.abs(y - ground(at(s, d, j + 1))) > slope) return false
      }
    }
    return true
  }

  function meadow() {
    for (const lake of lakes) {
      const water = lake.elevation
      const banks: Site[] = []
      for (let i = 0; i < 128; i++) {
        const { x: dx, z: dz } = circle(i / 128)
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
      for (const slope of [.23, .38]) for (const s of banks) {
        if (!safe(at(s, 1), 2, water) || !safe(at(s, 16), 3, water)) continue
        // Each drinker finds its own point on the irregular waterline.
        const shore: number[] = []
        for (const side of [-3.2, 3.2, -1, 1]) {
          let d = -2
          while (d <= 2 && ground(at(s, d, side)) <= water) d += .125
          if (d > 2 || d === -2) break
          const seat = d + (Math.abs(side) > 2 ? .96 : .58)
          let ok = true
          for (let x = seat; x < 4; x += .5) {
            const p = at(s, x, side)
            if (!safe(p, 1.6, water) || !clear(p.x, p.z, 1) ||
              Math.abs(ground(p) - ground(at(s, x + .5, side))) > slope * .5) ok = false
          }
          if (!ok) break
          shore.push(seat)
        }
        if (shore.length === 4 && walkable(s, 3, 23, 4, water, slope)) return { ...s, water, shore }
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
    /** The bears' strip at trunk `i`, tried on every side of it: from the tree they rub to the far end of their walk. */
    function* strips(i: number, slope: number, clearing: boolean) {
      const tree = trunk(i)
      for (let j = 0; j < 12; j++) {
        const dir = circle(((hash2(i, 7, seed) % 12) + j) / 12)
        const s = { ...at({ ...tree, dx: dir.x, dz: dir.z }, .71 + trees[i + 3] * .44), dx: dir.x, dz: dir.z }
        if (bank && dist2(at(s, 10), home) < 15 * 15) continue
        if (walkable(s, 0, 12, 2, water, slope, true) && (!clearing || open(s, i))) yield { ...s, tree }
      }
    }
    // At a tree in the first view, when one stands there with room beside it (#863).
    const { arrival } = ctx
    if (arrival) {
      const close = trunks.filter(i => trees[i + 3] >= 1.1 && dist2(trunk(i), arrival) < 80 * 80)
        .sort((a, b) => dist2(trunk(a), arrival) - dist2(trunk(b), arrival))
      const spots = close.map(i => ({ ...trunk(i), i }))
      const first = arrival.settle('black bears', { size: BLACK_BEAR_SIZE, room: 3, drawn: 84, tries: 40 }, place => {
        const spot = spots.find(s => s.x === place.x && s.z === place.z)!
        if (!safe(spot, 3, water)) return
        for (const s of strips(spot.i, .29, true)) {
          if ([0, 4, 8, 12].every(d => { const p = at(s, d); return arrival.open(p.x, p.z, 2) && arrival.sees(p.x, p.z, .8) })) return s
        }
      }, spots)
      if (first) return first
    }
    // A tall tree also lifts its lowest boughs clear of a bear on her hind legs.
    for (const clearing of [true, false]) for (const slope of [.16, .29]) for (const i of trunks) {
      const tree = trunk(i)
      if (clearing && trees[i + 3] < 1.1) continue
      if (!safe(tree, 3, water) || (bank && dist2(tree, home) < 18 * 18)) continue
      for (const s of strips(i, slope, clearing)) return s
    }
  }
  const elk = meadow()
  return { elk, bears: grove(elk) }
}
