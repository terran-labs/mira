/**
 * Cave light and cave finds after the owner's review of an Alpine volcano chamber (#724).
 *
 * The bugs these catch:
 *  - a chamber lit evenly orange by glow with no source: the owner's chamber on Alpine 373048, and
 *    any cold world's cave, must emit nothing;
 *  - crystals as an even scatter of one form: every cave holds at most its stated few finds, apart
 *    from one another, and a cave with more than one mixes the families.
 * The clear lane over every find's drawn vertices is held by cave-clear-lane-705.
 */
import { Ray, Vector3 } from 'three'
import { describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { terrainCaves } from '../../shared/previewParams'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { generateTerrain, type TerrainData } from '../../src/world/terrain/generate'
import { sealSeam } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { buildCavernVolume } from '../../src/world/terrain/caves/cavernVolume'
import { isVolcanoChamber } from '../../src/world/terrain/caves/cavernShape'
import { FIND_FAMILIES_PLACED, FIND_SPACING, buildFindGeometry, caveFindsSteps, findCount, planCaveFinds } from '../../src/world/terrain/caves/caveFinds'

function world(planet: string, seed: number): TerrainData {
  applyPlanet(planet, seed, { nameSeed: 1 })
  snapSeaLevel()
  params.set(terrainCaves.def.id, 1)
  const data = generateTerrain(seed, currentTerrainSettings())
  sealSeam(data)
  return data
}

describe('cave light comes from something visible; finds are few and varied (#724)', () => {
  it.each(['slab', 'geode'] as const)('shows the centre of a %s to the driver with backface culling', family => {
    const colour = { r: 0.65, g: 0.64, b: 0.7 }
    const ray = new Ray(new Vector3(0.035, 0.013, 2), new Vector3(0, 0, -1))
    for (const lod of [0, 1] as const) {
      const g = buildFindGeometry([{
        family, x: 0, y: 0, z: 0, nx: 0, ny: 0, nz: 1,
        size: 1, twist: 0, colour, accent: colour, seed: 42, variant: 0,
      }], lod)
      const point = (i: number) => new Vector3().fromArray(g.positions, g.indices[i] * 3)
      const hit = new Vector3()
      let visible = false
      for (let i = 0; i < g.indices.length; i += 3) {
        if (ray.intersectTriangle(point(i), point(i + 1), point(i + 2), true, hit) && hit.z > 0) {
          visible = true
          break
        }
      }
      expect(visible, `LOD ${lod}`).toBe(true)
    }
  })

  it("the owner's Alpine 373048 chamber, and every cave of a cold world, emits no glow", () => {
    for (const [planet, seed] of [['alpine', 373048], ['alpine', 7], ['ice', 7]] as const) {
      const data = world(planet, seed)
      const caves = data.caverns ?? []
      expect(caves.length, `${planet} ${seed} has caves`).toBeGreaterThan(0)
      if (planet === 'alpine' && seed === 373048) {
        // Alpine 373048 carries a volcano chamber on the cold flank (shifted onto a drivable
        // approach by #720) whose rock must emit strictly zero orange glow.
        expect(caves.some(isVolcanoChamber), 'alpine 373048 has a volcano chamber').toBe(true)
      }
      for (const c of caves) {
        if (c.yetiSanctuary) continue // Its hearth lights the ceiling.
        const glow = buildCavernVolume(data, c, 2).rock.glow
        let max = 0
        for (let i = 0; i < glow.length; i++) if (glow[i] > max) max = glow[i]
        expect(max, `${planet} ${seed} ${c.kind ?? c.archetype} at (${c.centreX.toFixed(0)}, ${c.centreZ.toFixed(0)}) glows`).toBe(0)
      }
    }
  }, 120000)

  it('every cave holds at most its stated few finds, apart, of more than one family when it has several', () => {
    for (const [planet, seed] of [['alpine', 373048], ['volcanic', 3], ['desert', 1], ['archipelago', 7], ['moon', 1]] as const) {
      const data = world(planet, seed)
      for (const c of (data.caverns ?? []).filter(c => c.hasCrystals)) {
        const volume = buildCavernVolume(data, c, 1), finds = planCaveFinds(data, c, volume)
        const label = `${planet} ${seed} ${c.kind ?? c.archetype}`
        expect(finds.length, `${label} count`).toBeLessThanOrEqual(findCount(c))
        // A driver on the way waits for one of them a frame, never for all.
        let pieces = 0
        for (const _ of caveFindsSteps(data, c, volume)) pieces++
        expect(pieces, `${label} a find at a time`).toBeGreaterThanOrEqual(finds.length)
        if (finds.length >= 2) expect(new Set(finds.map(f => f.family)).size, `${label} families`).toBeGreaterThanOrEqual(Math.min(2, FIND_FAMILIES_PLACED.length))
        for (const f of finds) for (const g of finds) {
          if (f !== g) expect(Math.hypot(f.x - g.x, f.y - g.y, f.z - g.z), `${label} spacing`).toBeGreaterThanOrEqual(FIND_SPACING)
        }
        if (finds.length) {
          const lod0 = buildFindGeometry(finds, 0), lod1 = buildFindGeometry(finds, 1)
          expect(lod1.triangles, `${label} LOD1 lighter`).toBeLessThan(lod0.triangles)
        }
      }
    }
  }, 180000)
})
