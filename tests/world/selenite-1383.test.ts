import * as THREE from 'three/webgpu'
import { expect, it } from 'vitest'
import { canonicalNameSeed } from '../../shared/publicWorldIdentity'
import { createWorld, GROUP_ALL, GROUP_TERRAIN, groups, RAPIER, initPhysics } from '../../src/core/physics'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { applyRealHoleOpenings } from '../../src/world/terrain/caves/realHoles'
import { buildCavernVolume, nearVoxel } from '../../src/world/terrain/caves/cavernVolume'
import { buildFindGeometry, planCaveFinds } from '../../src/world/terrain/caves/caveFinds'
import { clearLaneDistance, CLEAR_LANE_HALF, floorAt, toLocal, toWorld } from '../../src/world/terrain/caves/cavernShape'
import { CavernWondersObject, paletteForCavern } from '../../src/world/terrain/caves/formations'
import { caveRockGeometry } from '../../src/world/terrain/caves/rockMaterial'
import { growHallStone, hallBuffers } from '../../src/world/terrain/caves/formations/hallStone'
import { seleniteExit } from '../../src/world/terrain/caves/formations/exitSite'
import { rig, drive, VEHICLES } from '../vehicles2/caveDriveScenarios'

it('leaves every old find unchanged against a bright sky', () => {
  const colour = { r: 0.65, g: 0.64, b: 0.7 }
  const finds = (['cluster', 'slab', 'geode'] as const).map(family => ({
    family, x: 0, y: 0, z: 0, nx: 0, ny: 0, nz: 1,
    size: 1, twist: 0, colour, accent: colour, seed: 42, variant: 0,
  }))
  for (const level of [0, 1] as const) {
    const g = buildFindGeometry(finds, level)
    for (let i = 0; i < g.attrs.length; i += 4) {
      // The edge factor is largest at grazing incidence. Test that case at unit grain.
      const gain = Math.max(0, -g.attrs[i]) * Math.min(1, g.colors[i / 4 * 3])
      if (gain !== 0) throw new Error('Daylight reached an existing find')
    }
  }
})

it('lets all five vehicles drive past a solid selenite growth and out of the mountain', async () => {
  const seed = 349433
  applyPlanet('alpine', seed, { fresh: true, resetWorld: true, nameSeed: canonicalNameSeed('alpine') })
  snapSeaLevel()
  const data = generateTerrain(seed, currentTerrainSettings())
  sealSeam(data)
  applyRealHoleOpenings(data)
  const cave = seleniteExit(data)!
  expect(cave).toBeTruthy()
  const volume = buildCavernVolume(data, cave, nearVoxel(cave))
  const original = growHallStone(data, cave, volume, { lod: 1, density: 0.66 })!
  const made = growHallStone(data, cave, volume, { lod: 1, density: 0.66, blades: true })!
  expect(made?.exit).toBeTruthy()
  const hall = structuredClone(made, { transfer: hallBuffers(made) })
  expect(made.exit!.positions.byteLength).toBe(0)
  const growth = hall.exit!
  expect(growth.triangles).toBeLessThanOrEqual(1500)
  expect(growth.attrs.every(Number.isFinite)).toBe(true)
  // Transmission vanishes at the buried roots. Even a bright specular
  // facet cannot transmit more than the sky through the opening.
  const weights = growth.attrs.filter((_, i) => i % 4 === 0)
  expect(weights.some(w => w === 0)).toBe(true)
  expect(weights.some(w => w < 0)).toBe(true)
  expect(weights.every(w => w >= -1 && w <= 0)).toBe(true)
  const { vertices, indices } = hall.solid
  expect(indices.length).toBeGreaterThan(original.solid.indices.length)
  let margin = Infinity
  const q = { s: 0, t: 0 }
  for (const p of [vertices.subarray(original.solid.vertices.length), growth.positions]) {
    for (let i = 0; i < p.length; i += 3) {
      toLocal(cave, p[i] + cave.centreX, p[i + 2] + cave.centreZ, q)
      margin = Math.min(margin, clearLaneDistance(cave, q.s, q.t) - CLEAR_LANE_HALF)
    }
  }
  expect(margin).toBeGreaterThanOrEqual(1)
  const old = planCaveFinds(data, cave, volume)
  const material = new THREE.MeshBasicMaterial()
  const rock = volume.rock
  const before = rock.positions.slice()
  const host = new THREE.Mesh(caveRockGeometry('exit', { ...rock, light: rock.occlusion }), material)
  const plan = { placement: cave, palette: paletteForCavern(data.settings.look, cave), speleothems: [], ready: hall }
  const object = new CavernWondersObject(plan, material, 0, 0, true, 1, old, volume, host)
  expect(object.hasBlades).toBe(true)
  expect(object.levelMeshes.filter(m => m.geometry.hasAttribute('findAttr'))).toHaveLength(1)
  await initPhysics()
  const end = cave.exitPortal!, start = end - 16
  // Only the installed formations can stop this probe. The mountain
  // behind them would hide a missing collider.
  const world = createWorld(9.81)
  const sensor = toWorld(cave, end - 3.5, 0, { x: 0, z: 0 })
  const ray = new RAPIER.Ray({ ...sensor, y: cave.exitY! + 1.2 }, { x: -cave.dirZ, y: 0, z: cave.dirX })
  object.attachStone(world, cave.centreX, cave.centreZ)
  world.step()
  expect(world.castRay(ray, 10, true)?.timeOfImpact).toBeLessThan(cave.tunnelHalf)
  object.dispose()
  expect(world.colliders.len()).toBe(0)
  world.free()
  expect(Buffer.from(before.buffer).equals(Buffer.from(rock.positions.buffer))).toBe(true)
  host.geometry.dispose()
  material.dispose()

  const mouth = { data, cave, exit: true, ground: new HeightSampler(data), label: 'Alpine exit' }
  for (const [kind, config, name] of VEHICLES) {
    const r = rig(mouth, kind, config, 9.81, start, floorAt(cave, start) + 1.4, false, true)
    r.h.world.createCollider(RAPIER.ColliderDesc.trimesh(vertices.slice(), indices.slice(), RAPIER.TriMeshFlags.FIX_INTERNAL_EDGES)
      .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)).setTranslation(cave.centreX, 0, cave.centreZ))
    expect(drive(r, 1, s => s - end, 10), name).toBeGreaterThanOrEqual(10)
  }
}, 30000)
