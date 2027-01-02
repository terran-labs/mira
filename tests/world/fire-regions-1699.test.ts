import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { applyPlanet } from '../../src/world/planets'
import { FIRE_MAX_GRADE, FIRE_RUNOUT, FIRE_TURN_RADIUS } from '../../src/world/terrain/fireApron'
import { fireRegionAt } from '../../src/world/terrain/fireRegions'
import { packClipmap } from '../../src/world/terrain/clipmapField'
import { rootClear } from '../../src/world/terrain/obsidianBlades/ramps'
import type { TerrainData } from '../../src/world/terrain/generate'
import { PAD_DECK_RADIUS, PAD_SURFACE_RADIUS, ROAD_FLAT_HALF } from '../../src/world/terrain/roadConstants'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { SPAWN_CLEARANCE, spawnPointAt } from '../../src/world/terrain/spawn'
import { sharedTerrain } from './sharedTerrain'

it('seats the Fire deck and leaves room to turn or drive straight off it', () => {
  // Seed 1 tipped a second buggy beside the pad. On 51 a road cut crosses
  // the view, and on the public world the ramp toe is above the old pad.
  for (const seed of [1, 12, 51, 982014, 689478]) {
    applyPlanet('volcanic', seed, { fresh: true, resetWorld: true, source: 'preset', nameSeed: 0 })
    const data = sharedTerrain(seed, currentTerrainSettings())
    const s = new HeightSampler(data), start = spawnPointAt(s, 0)
    const base = data.spaceBases![0], deck = base.y + base.plan!.arrivalDisc!.y
    expect(start.y - SPAWN_CLEARANCE, String(seed)).toBeCloseTo(deck, 5)
    const dx = -Math.sin(start.heading), dz = -Math.cos(start.heading)
    const up = { x: 0, y: 1, z: 0 }
    let lowest = 1, gap = 0
    for (let x = -FIRE_RUNOUT; x <= FIRE_RUNOUT; x++) {
      for (let z = -FIRE_RUNOUT; z <= FIRE_RUNOUT; z++) {
        const r = Math.sqrt(x * x + z * z)
        if (r > FIRE_RUNOUT || (r > FIRE_TURN_RADIUS && x * dx + z * dz < r * Math.cos(Math.PI / 12))) continue
        const u = start.x + x, v = start.z + z
        if (r <= PAD_DECK_RADIUS) gap = Math.max(gap, Math.abs(s.heightAt(u, v) - deck))
        lowest = Math.min(lowest, s.normalAt(u, v, up).y)
      }
    }
    expect(gap, String(seed)).toBeCloseTo(0, 5)
    expect(lowest, String(seed)).toBeGreaterThanOrEqual(1 / Math.sqrt(1 + FIRE_MAX_GRADE ** 2) - 1e-6)
  }
})

it('keeps Fire land and placement decisions reproducible across browsers', () => {
  const source = (file: string) => readFileSync('src/world/' + file + '.ts', 'utf8')
  const unstable = /Math\.(hypot|atan2?|sin|cos|tan|pow|exp|random)\(/
  const glass = ['layout', 'ramps', 'shape', 'shelf', 'direction', 'field', 'obstacles', 'falls']
  for (const file of ['fireRegions', 'fireCrust', 'fireLand', 'fireLava', 'fireApron', 'launchCorridor', ...glass.map(name => 'obsidianBlades/' + name)]) {
    expect(source('terrain/' + file), file).not.toMatch(unstable)
  }
  const residents = ['chime/sites', 'chime/singer', 'chime/survey', 'creatures/obsidianFauna/glassBank',
    'creatures/volcanicFauna/plan', 'creatures/arrival']
  for (const file of residents) {
    expect(source(file), file).not.toMatch(unstable)
    // The general wrapping helper uses the platform hypotenuse.
    expect(source(file), file).not.toMatch(/\bwrapDistance\s*\(/)
  }
  // Shared modules still contain older calculations for other worlds.
  const shared = [
    ['terrain/sceneryOccupancy', /launchHalfWidth|length2D\(band, step/],
    ['terrain/generate', /protectWriteDisk\(s\./],
    ['terrain/scatter', /ax - bx \* t|site\.width \/ 2 \+ 7/],
    ['terrain/lava', /const sill = fire|> Math.min\(half, pool.radius\)/],
    ['architecture/siteGrading', /const distance = g.landing|px - a\[0\] - t \* sx/],
    ['architecture/spaceBaseLayout', /SPAWN_BLEND_RADIUS \+ spare/],
  ] as const
  for (const [file, feature] of shared) {
    const decisions = source(file).split('\n').filter(line => feature.test(line))
    expect(decisions.length, file).toBeGreaterThan(0)
    expect(decisions.join('\n'), file).not.toMatch(unstable)
  }
})

it('keeps a glass root clear even when its centre is beyond the graded shoulder', () => {
  const terrain = {
    size: 2048, layout: { spawns: [{ x: 300, z: 0 }] },
    roads: [{ width: 11, closed: false, points: [{ x: 0, z: -100 }, { x: 0, z: 100 }] }],
    architectures: [{ kind: 'spine-ramp', x: 600, z: 0, radius: 22, scale: 2 }],
    spaceBases: [{ x: 900, z: 0, footprintRadius: 60 }],
  } as TerrainData
  for (const radius of [20, 48]) {
    for (const [x, width] of [[0, ROAD_FLAT_HALF], [300, PAD_SURFACE_RADIUS], [600, 44], [900, 60]]) {
      expect(rootClear(terrain, x + width + radius + 2, 0, radius)).toBe(false)
      expect(rootClear(terrain, x + width + radius + 4, 0, radius)).toBe(true)
    }
  }
})

it('marks only the breaks of a planar Fire slope without changing its height or normal', () => {
  applyPlanet('volcanic', 504515, { fresh: true, resetWorld: true, source: 'preset', nameSeed: 0 })
  const d = sharedTerrain(504515, currentTerrainSettings())
  const n = d.resolution - 1
  const heights = d.heights.map((_, i) => 40 - Math.abs(i % d.resolution - n / 2) * d.cell * .5)
  const terrain = { ...d, heights }
  const plain = packClipmap(terrain)
  const baked = packClipmap(terrain, true)
  for (const z of [0, n / 2, n - 1]) for (const x of [0, n / 2 - 1, n / 2, n / 2 + 1, n - 1]) {
    const i = (z * n + x) * 4
    expect(baked[i]).toBe(plain[i])
    expect(baked[i + 3]).toBe(plain[i + 3])
    expect((baked[i + 1] * 16384) % 2).toBe(x === 0 || x === n / 2 ? 1 : 0)
  }
})

it('carries all three Fire regions through the worker boundary and across the world seam', () => {
  const seed = 504515
  applyPlanet('volcanic', seed, { fresh: true, resetWorld: true, source: 'preset', nameSeed: 0 })
  const d = sharedTerrain(seed, currentTerrainSettings())
  const copy = { ...d, fireRegions: structuredClone(d.fireRegions) }
  const count = [0, 0, 0]
  const half = d.size / 2
  for (let j = 0; j < d.resolution - 1; j += 4) {
    const z = j * d.cell - half
    expect(fireRegionAt(copy, -half, z)).toEqual(fireRegionAt(d, half, z))
    expect(fireRegionAt(copy, z, half)).toEqual(fireRegionAt(d, z, -half))
    for (let i = 0; i < d.resolution - 1; i += 4) {
      if (d.heights[j * d.resolution + i] <= 0) continue
      const { ridge, canyon, plains } = fireRegionAt(copy, i * d.cell - half, z)
      const areas = [ridge, canyon, plains]
      if (Math.min(...areas) < 0 || Math.abs(ridge + canyon + plains - 1) > 1e-6) throw Error('Invalid Fire weights')
      count[areas.indexOf(Math.max(...areas))]++
    }
  }
  expect(Math.min(...count)).toBeGreaterThanOrEqual(count.reduce((a, b) => a + b, 0) / 5)
})
