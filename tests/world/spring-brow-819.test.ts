/**
 * What hangs at a spring cave's mouth (#819): roots and vines on Tropic, ice on Glacial. The faults a player
 * would meet: a root or an icicle hanging from open air, one that blocks the way in, a palm standing on
 * ground the cave has taken away, and a mouth that is dressed differently for two players in the same world.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { terrainCaves } from '../../shared/previewParams'
import { wrapDelta } from '../../shared/wrap'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { applyRealHoleOpenings, supportBelowAt, terrainSurfaceAt } from '../../src/world/terrain/caves/realHoles'
import { springRoofAt } from '../../src/world/terrain/caves/springBrow'
import { type TerrainData, generateTerrain } from '../../src/world/terrain/generate'
import { planSpringIce } from '../../src/world/terrain/glacialFlora/springIce'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { sampleGrid } from '../../src/world/terrain/surface'
import { ROOT_LENGTH, buildSpringGarden } from '../../src/world/terrain/tropicFlora/springGarden'

const saved = params.snapshot('all')
afterEach(() => { params.applySnapshot(saved); snapSeaLevel() })

const world = (planet: string, seed: number): TerrainData => {
  applyPlanet(planet, seed, { fresh: true, nameSeed: 1 })
  snapSeaLevel()
  params.set(terrainCaves.def.id, 1)
  return generateTerrain(seed, currentTerrainSettings())
}
/** The tallest vehicle, metres (the Leviathan), and half the width it needs. */
const TALLEST = 6, HALF_WAY = 4.5

function holds(data: TerrainData, hung: readonly { x: number; y: number; z: number; length: number }[]): void {
  const caves = data.caverns!.filter(c => c.solved)
  expect(caves.length).toBeGreaterThan(0)
  expect(hung.length).toBeGreaterThan(0)
  for (const p of hung) {
    const far = (c: (typeof caves)[number]) => Math.hypot(c.mouths![0].x - p.x, c.mouths![0].z - p.z)
    const c = caves.reduce((a, b) => far(a) < far(b) ? a : b)
    const m = c.mouths![0], roof = springRoofAt(data, c, p.x, p.z)
    expect(roof, `nothing over ${p.x} ${p.z}`).toBeDefined()
    expect(p.y).toBeGreaterThanOrEqual(roof!.y)
    expect(p.y - roof!.y).toBeLessThan(roof!.thick)
    const side = Math.abs((p.x - m.x) * m.outZ - (p.z - m.z) * m.outX)
    if (side < HALF_WAY) expect(roof!.drop - (roof!.y - (p.y - p.length))).toBeGreaterThan(TALLEST)
  }
}

describe('what hangs at a spring (#819)', () => {
  it('hangs Tropic roots from rock, clear of the way in, and keeps its ferns off roads and pads', () => {
    for (const seed of [751482, 7]) {
      const data = world('archipelago', seed), garden = buildSpringGarden(data)
      expect(buildSpringGarden(data)).toEqual(garden)
      holds(data, garden.filter(p => p.kind === 'spring-roots' || p.kind === 'spring-vine').map(p => ({ ...p, length: ROOT_LENGTH * p.scale * p.tall })))
      for (const p of garden.filter(q => q.kind === 'sunscroll')) {
        expect(sampleGrid(data, data.roadDist, p.x, p.z)).toBeGreaterThan(8)
        for (const s of data.layout.spawns) expect(Math.hypot(wrapDelta(p.x, s.x, data.size), wrapDelta(p.z, s.z, data.size))).toBeGreaterThan(20)
      }
      applyRealHoleOpenings(data)
      for (const p of garden.filter(q => q.kind === 'sunscroll')) {
        const under = p.y - supportBelowAt(data, p.x, p.y + 1, p.z, terrainSurfaceAt(data, p.x, p.z)).y
        expect(under, `the palm at ${p.x} ${p.z} over its ground`).toBeLessThan(0.3)
      }
    }
  }, 60_000)

  it('hangs Glacial ice from rock and clear of the way in', () => {
    for (const seed of [1, 7]) {
      const data = world('ice', seed), sampler = new HeightSampler(data), ice = planSpringIce(sampler)
      expect(planSpringIce(sampler)).toEqual(ice)
      holds(data, ice.map(p => ({ ...p, length: p.height })))
    }
  }, 60_000)
})
