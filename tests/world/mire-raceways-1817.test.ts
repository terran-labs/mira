import { afterEach, expect, it } from 'vitest'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { defaultPasses, generateTerrain } from '../../src/world/terrain/generate'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { packClipmap } from '../../src/world/terrain/clipmapField'
import { ROAD_FLAT_HALF } from '../../src/world/terrain/roadConstants'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { lavaSurfaceAt } from '../../src/world/terrain/lava'
import { structuralOccupancy } from '../../src/world/terrain/sceneryOccupancy'

afterEach(() => {
  applyPlanet('volcanic', 1)
  snapSeaLevel()
})

it('keeps the roads, shores and seam intact and reserves the driving surfaces', () => {
  const seed = 83514
  applyPlanet('swamp', seed, { fresh: true, resetWorld: true, source: 'preset', nameSeed: 0 })
  snapSeaLevel()
  const settings = currentTerrainSettings()
  const old = generateTerrain(seed, settings, { passes: defaultPasses() })
  const data = generateTerrain(seed, settings)
  const { tracks, slabs } = data.mireCourse!
  const occupied = structuralOccupancy(data)
  const n = data.resolution
  let changed = 0
  for (let i = 0; i < data.heights.length; i++) {
    if (old.heights[i] === data.heights[i]) continue
    changed++
    if (!Number.isFinite(data.heights[i]) || data.roadDist[i] <= ROAD_FLAT_HALF ||
      old.heights[i] <= 0 || data.heights[i] <= 0 || i % n === 0 || i % n === n - 1 ||
      i < n || i >= n * (n - 1)) throw new Error('Unsafe ground change at cell ' + i)
  }
  expect(changed).toBeGreaterThan(0)
  for (const p of [...tracks, ...slabs]) expect(occupied.overlaps(p.x, p.z, 1)).toBe(true)
  const crossing = tracks.find(t => t.crossing)!
  const ground = new HeightSampler(data)
  const gate = data.mireCourse!.entrance!
  const posts = slabs.filter(s => s.standing)
  expect(posts).toHaveLength(2)
  for (const post of posts) {
    const toeX = post.x - post.dx * post.length, toeZ = post.z - post.dz * post.length
    expect(post.foot).toBeLessThan(ground.heightAt(toeX, toeZ))
    expect(post.foot + post.rise).toBeGreaterThan(ground.heightAt(post.x, post.z))
    // A standing stone must lean into the opening, never across its centre.
    const side = (post.x - gate.x) * gate.dz - (post.z - gate.z) * gate.dx
    expect(side * (post.dx * gate.dz - post.dz * gate.dx)).toBeLessThan(0)
    expect(Math.abs(side) - post.width / 2).toBeGreaterThan(ROAD_FLAT_HALF / 2)
  }
  const depth = (along: number, side: number) => {
    const x = crossing.x + along * crossing.dx - side * crossing.dz
    const z = crossing.z + along * crossing.dz + side * crossing.dx
    return lavaSurfaceAt(data.lava, x, z, 0) - ground.heightAt(x, z)
  }
  expect(depth(0, 0)).toBeGreaterThan(0)
  // The water closes against dry earth on all four sides, with a bypass
  // on both straights and a dry landing beyond the far bank.
  for (const sign of [-1, 1]) {
    expect(depth(0, sign * crossing.radius)).toBeLessThan(0)
    expect(depth(sign * crossing.radius, 0)).toBeLessThan(0)
  }
})

it('preserves the road and filters both sides of a Mire edge across a tile corner', () => {
  applyPlanet('swamp', 7)
  const data = generateTerrain(7, currentTerrainSettings(), { passes: defaultPasses(), resolution: 129 })
  const before = packClipmap(data)
  const n = data.resolution - 1
  const surface = new Uint8Array(data.heights.length)
  surface[0] = 2
  data.mireCourse = { tracks: [], slabs: [], surface }
  const after = packClipmap(data)
  for (let z = 0; z < n; z++) for (let x = 0; x < n; x++) {
    const k = (z * n + x) * 4 + 2
    const code = after[k] * 8192
    if (Math.floor(after[k]) !== Math.floor(before[k]) || code % 8 !== surface[z * (n + 1) + x])
      throw new Error('Course packing changed the road or ground type')
    if (Math.min(x, n - x) <= 1 && Math.min(z, n - z) <= 1)
      expect(code % 16).toBeGreaterThanOrEqual(8)
  }
})
