import { expect, it } from 'vitest'
import { wrapDistance } from '../../shared/wrap'
import { findWhaleSite, whaleSiteAt, WHALE_RADIUS } from '../../src/world/creatures/seaFauna/whaleSite'
import type { TerrainData } from '../../src/world/terrain/generate'

const data = {
  seed: 1089, cell: 4, size: 2048, resolution: 513, heights: new Float32Array(513 * 513),
  settings: { look: 3 }, layout: { spawns: [{ x: 990, z: 30 }], volcano: { x: 0, z: 0 } },
} as TerrainData
const sea = { sea: 0, oceanDepthAt: () => 62 }
const base = {
  x: 0, y: 0, z: 0, yaw: 0, seed: 1089, look: 3, archetype: 'pavilion-hangar',
  footprintRadius: 86, plinthRadius: 68,
} as const

it('starts at the landing and prefers water in front when both sides are clear', () => {
  const featured = {
    biome: 'archipelago', design: base.archetype, x: 0, z: 0, heading: Math.PI / 2,
    spots: [{ x: 0, z: 0 }], joined: true,
  } as const
  const home = findWhaleSite({ ...data, spaceBases: [{ ...base, featured }] }, sea, 28)!
  expect(home.x).toBeLessThan(0)
  expect(home.z).toBeCloseTo(0)
  const pad = data.layout.spawns[0]
  expect(wrapDistance(home.x, home.z, featured.x, featured.z, data.size)).toBeLessThan(
    wrapDistance(home.x, home.z, pad.x, pad.z, data.size))
})

it('rejects a shelf or base under a fluke even when the centre is deep', () => {
  const a = findWhaleSite(data, sea, 28)!
  expect(a).toEqual(findWhaleSite(data, sea, 28))
  const reef = { ...sea, oceanDepthAt: (x: number, z: number) =>
    wrapDistance(x, z, a.x + .82 * WHALE_RADIUS, a.z, data.size) < 6 ? 8 : 62 }
  expect(whaleSiteAt(data, reef, 28, a.x, a.z)).toBeNull()
  const edge = { ...base, x: a.x + WHALE_RADIUS, z: a.z, footprintRadius: 10, plinthRadius: 6 }
  expect(whaleSiteAt({ ...data, spaceBases: [edge] }, sea, 28, a.x, a.z)).toBeNull()
  expect(findWhaleSite(data, { ...sea, oceanDepthAt: () => 0 }, 28)).toBeNull()
})
