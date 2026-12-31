import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { applyPlanet } from '../../src/world/planets'
import { fireRegionAt } from '../../src/world/terrain/fireRegions'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { sharedTerrain } from './sharedTerrain'

it('keeps Fire land and placement decisions reproducible across browsers', () => {
  const source = (file: string) => readFileSync('src/world/' + file + '.ts', 'utf8')
  const unstable = /Math\.(hypot|atan2?|sin|cos|tan|pow|exp|random)\(/
  const glass = ['layout', 'ramps', 'shape', 'shelf', 'direction', 'field', 'obstacles', 'falls']
  for (const file of ['fireRegions', 'fireCrust', 'fireLand', 'fireLava', ...glass.map(name => 'obsidianBlades/' + name)]) {
    expect(source('terrain/' + file), file).not.toMatch(unstable)
  }
  // Shared modules still contain older calculations for other worlds.
  const shared = [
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
