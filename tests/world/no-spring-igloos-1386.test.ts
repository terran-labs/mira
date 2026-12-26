import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { terrainCaves } from '../../shared/previewParams'
import { createWorld, initPhysics, RAPIER } from '../../src/core/physics'
import { applyPlanet, applyWorldLink } from '../../src/world/planets'
import { Caverns } from '../../src/world/terrain/caves/Caverns'
import { insideEnclosureAt } from '../../src/world/terrain/caves/enclosurePlan'
import { nearCavern } from '../../src/world/terrain/caves/cavernLayout'
import { createCaveRock } from '../../src/world/terrain/caves/rockMaterial'
import { worldEnclosures } from '../../src/world/terrain/caves/skyAccess'
import type { Game, System } from '../../src/core/Game'
import { emptyInput } from '../../src/core/Input'
import { PLANETS } from '../../src/world/planetRecipes'
import { ProceduralTerrain } from '../../src/world/terrain/ProceduralTerrain'
import { confluenceLine, drapedRivers, receivingWater } from '../../src/world/water/falls'
import { worldSpringCaves } from '../../src/world/terrain/springCaveLayout'
import { sharedTerrain } from './sharedTerrain'
import { createTerrainMaterial } from '../../src/world/terrain/material'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings, hasMarsOceans } from '../../src/world/terrain/settings'

beforeAll(initPhysics)
afterEach(() => {
  params.set(worldSpringCaves.def.id, worldSpringCaves.def.default)
  applyPlanet('volcanic', 1)
  params.set(terrainCaves.def.id, terrainCaves.def.default)
})

// A shell used to arrive only after the player approached the source. Exercise the actual
// terrain systems and cast up from the pool so an invisible roof fails too.
describe('open river sources (#1386)', () => {
  for (const { id } of PLANETS) {
    it(`${id} seats each source and leaves its sky clear unless a real cavern feeds it`, () => {
      let checked = 0
      for (const seed of [1, id === 'alpine' ? 856324 : 7]) {
        applyPlanet(id, seed, { fresh: true, nameSeed: seed === 856324 ? 625311224 : 1 })
        params.set(worldSpringCaves.def.id, seed !== 1)
        const settings = currentTerrainSettings()
        if (settings.dry || hasMarsOceans(settings)) {
          expect(sharedTerrain(seed, settings).lava.rivers).toHaveLength(0)
          continue
        }
        const scene = new THREE.Scene(), physics = createWorld(9.81)
        const game = {
          scene, world: physics, camera: new THREE.PerspectiveCamera(), canvas: {}, input: { state: emptyInput() },
          renderer: { toneMappingExposure: 1, backend: {} }, time: 0, tick: 0, coveredIdle: false,
          worldDrawDue: () => false, add: (s: System) => s, remove: (s: System) => s.dispose?.(),
        } as unknown as Game
        const terrain = new ProceduralTerrain(game, seed)
        try {
          const data = terrain.data, ground = new HeightSampler(data)
          expect(worldEnclosures(data).length).toBe(data.caverns?.length ?? 0)
          const lines = drapedRivers(data.lava, ground, -Infinity, true)
          const still = receivingWater(data.lava, -Infinity, true)
          for (const [i, r] of data.lava.rivers.entries()) {
            if (r.overflow) continue
            checked++
            const at = `${id} ${seed} river ${i}`
            const source = r.source!, route = r.headwater!
            expect(source, at).toBeDefined()
            expect(route, at).toBeDefined()
            expect(lines[i][0], at).toMatchObject({ x: source.x, z: source.z })
            expect(lines[i][0].y, at).toBeCloseTo(source.surface, 3)
            expect(ground.heightAt(source.x, source.z), at).toBeLessThan(source.surface)
            // The first cross-section must merge into the pool before the ribbon starts.
            const start = confluenceLine(lines[i], still, still)[0]
            expect(start.blend, at).toBe(1)
            expect(start.fade, at).toBe(0)
            if (route.kind === 'portal') {
              expect(data.caverns?.some(c => c.kind === 'spring-outlet' && Math.hypot(c.centreX - source.x, c.centreZ - source.z) <= c.clearRadius), at).toBe(true)
              continue
            }
            const length = Math.hypot(route.mouth.x - source.x, route.mouth.z - source.z)
            for (let d = 0; d <= length; d += data.cell / 4) {
              const x = source.x + d * route.dirX, z = source.z + d * route.dirZ
              expect(ground.heightAt(x, z), at).toBeLessThan(source.surface)
            }
            if (nearCavern(data, source.x, source.z, 2)) continue
            expect(insideEnclosureAt(data, source.x, source.surface + 1, source.z), at).toBe(false)
            game.camera.position.set(source.x, source.surface + 1, source.z)
            terrain.caverns.syncColliders(source.x, source.z)
            physics.step()
            const ray = new RAPIER.Ray({ x: source.x, y: source.surface + 0.2, z: source.z }, { x: 0, y: 1, z: 0 })
            expect(physics.castRay(ray, 32, true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS), at).toBeNull()
          }
          const shells: string[] = []
          scene.traverse(o => {
            for (const name of [o.name, o instanceof THREE.Mesh ? o.geometry.name : '']) {
              if (/^spring-cave|hoodVolume/.test(name)) shells.push(name)
            }
          })
          expect(shells).toEqual([])
        } finally {
          terrain.dispose()
          physics.free()
        }
      }
      const settings = currentTerrainSettings()
      if (!settings.dry && !hasMarsOceans(settings)) expect(checked).toBeGreaterThan(0)
    }, 60_000)
  }

  it('still reads both values carried by old world links', () => {
    for (const flag of [true, false]) {
      expect(applyWorldLink(`alpine.856324~terrain.alpineRevision=2,world.nameSeed=625311224,world.springCaves=${flag},v=1`)).toBeTruthy()
      expect(worldSpringCaves.value).toBe(flag)
    }
  })

  it('keeps cave lava flickering in a world that also has springs', () => {
    applyPlanet('volcanic', 4)
    const data = sharedTerrain(4, currentTerrainSettings(), { sealed: true })
    const ground = new HeightSampler(data)
    expect(data.caves?.length).toBeGreaterThan(0)
    const physics = createWorld(9.81), scene = new THREE.Scene()
    const look = createTerrainMaterial(), rock = createCaveRock(look)
    const caverns = new Caverns(scene, physics, ground, undefined, look, rock)
    try {
      const before = rock.clock.value
      caverns.update(0.5)
      caverns.update(Number.NaN)
      expect(rock.clock.value).toBeCloseTo(before + 0.5)
    } finally {
      caverns.dispose(); rock.dispose(); look.dispose(); physics.free()
    }
  }, 60_000)
})
