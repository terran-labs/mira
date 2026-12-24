/**
 * A brush stroke moves no plant, grotto, wreck or rock that it does not touch (#542).
 *
 * The bug this catches: several plantings draw every place from one run of random numbers, or pick
 * the best few places in the whole world. One hollow dug on a hillside then moved every giant plant
 * on the planet, the ones beside the player included, and their solid stems with them.
 */
import { describe, expect, it } from 'vitest'
import { PLANETS } from '../../src/world/planets'
import { type TerrainData } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { SCULPT } from '../../src/world/terrain/sculpt'
import { holdAt, structureHold } from '../../src/world/terrain/heldGround'
import { wrapDelta } from '../../shared/wrap'
import { key, planted, world, type Named, type Spot } from './planted'

/** Where to dig: free ground inland, on a shore and on the deep sea bed, then one thing of every kind the world has. */
function spots(d: TerrainData, all: Named): Spot[] {
  const half = d.size / 2, n = d.resolution, held = structureHold(d), out: Spot[] = []
  const near = (a: Spot, x: number, z: number, r: number) => Math.hypot(wrapDelta(x, a.x, d.size), wrapDelta(z, a.z, d.size)) < r
  const free = (x: number, z: number) => holdAt(d, held, x, z) === 0 && !d.lava.pools.some(p => near(p, x, z, p.radius + 60))
  for (const [low, high] of [[4, 200], [-1.5, 1.5], [-60, -14]]) {
    search: for (let j = 9; j < n - 8; j += 5) for (let i = 9; i < n - 8; i += 5) {
      const x = -half + i * d.cell, z = -half + j * d.cell, y = d.heights[j * n + i]
      if (y < low || y > high || d.roadDist[j * n + i] < 40 || !free(x, z) || out.some(o => near(o, x, z, 300))) continue
      out.push({ x, z })
      break search
    }
  }
  // The first of each kind: losing it is what deals every later one afresh where one run of numbers places them all.
  for (const list of Object.values(all)) {
    const first = list.find(o => free(o.x, o.z))
    if (first && !out.some(o => near(o, first.x, first.z, 30))) out.push({ x: first.x, z: first.z })
  }
  return out
}

/** How far the highest thing of a kind stands over its own ground, m. Fish swim, and are left out. */
function gaps(data: TerrainData, all: Named, near: (o: Spot) => boolean): Record<string, number> {
  const s = new HeightSampler(data), out: Record<string, number> = {}
  for (const [name, list] of Object.entries(all)) {
    if (name === 'fish') continue
    for (const o of list as readonly (Spot & { y?: number })[]) if (o.y !== undefined && near(o)) out[name] = Math.max(out[name] ?? -Infinity, o.y - s.heightAt(o.x, o.z))
  }
  return out
}

const REACH = 160
describe.each(PLANETS.map(p => p.id))('a stroke on %s', id => {
  it('moves nothing planted beyond its reach, and leaves nothing hanging over the hole', () => {
    const plain = world(id), before = planted(plain), at = spots(plain, before)
    expect(at.length, 'free ground to shape').toBeGreaterThan(0)
    const moved: string[] = [], hanging: string[] = [], sits = gaps(plain, before, () => true)
    for (const spot of at) {
      const shaped = world(id, { sculpt: [{ t: SCULPT.carve, ...spot, r: 40, a: 12 }, { t: SCULPT.raise, x: spot.x + 60, z: spot.z, r: 24, a: 9 }] }), after = planted(shaped)
      const far = (o: Spot) => Math.hypot(wrapDelta(o.x, spot.x, plain.size), wrapDelta(o.z, spot.z, plain.size)) > REACH
      let ground = 0
      for (let i = 0; i < plain.heights.length; i++) {
        if (shaped.heights[i] !== plain.heights[i] && far({ x: (i % plain.resolution) * plain.cell - plain.size / 2, z: Math.floor(i / plain.resolution) * plain.cell - plain.size / 2 })) ground++
      }
      if (ground) moved.push(`the ground itself at ${spot.x.toFixed(0)},${spot.z.toFixed(0)}: ${ground} places`)
      for (const [name, gap] of Object.entries(gaps(shaped, after, o => !far(o)))) {
        if (gap > sits[name] + 0.1) hanging.push(`${name} at ${spot.x.toFixed(0)},${spot.z.toFixed(0)}: ${(gap - sits[name]).toFixed(1)} m`)
      }
      for (const name of Object.keys(before)) {
        const was = new Set(before[name].filter(far).map(key)), now = new Set((after[name] ?? []).filter(far).map(key))
        const gone = [...was].filter(k => !now.has(k)).length, come = [...now].filter(k => !was.has(k)).length
        if (gone || come) moved.push(`${name} at ${spot.x.toFixed(0)},${spot.z.toFixed(0)}: ${gone} of ${was.size} gone, ${come} new`)
      }
    }
    console.info(`${id}: ${Object.entries(before).filter(([, v]) => v.length).map(([k, v]) => `${k} ${v.length}`).join(', ')}`)
    expect(moved).toEqual([])
    expect(hanging).toEqual([])
  }, 120_000)
})
