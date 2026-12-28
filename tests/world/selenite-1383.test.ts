import { expect, it } from 'vitest'
import { canonicalNameSeed } from '../../shared/publicWorldIdentity'
import { GROUP_ALL, GROUP_TERRAIN, RAPIER, groups, initPhysics } from '../../src/core/physics'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { applyRealHoleOpenings } from '../../src/world/terrain/caves/realHoles'
import { buildCavernVolume, nearVoxel } from '../../src/world/terrain/caves/cavernVolume'
import { buildFindGeometry, planCaveFinds } from '../../src/world/terrain/caves/caveFinds'
import { clearLaneDistance, CLEAR_LANE_HALF, floorAt, toLocal } from '../../src/world/terrain/caves/cavernShape'
import { growHallStone, hallBuffers } from '../../src/world/terrain/caves/formations/hallStone'
import { seleniteExit } from '../../src/world/terrain/caves/formations/exitSite'
import { rig, drive, VEHICLES } from '../vehicles2/caveDriveScenarios'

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
  // JS twin of the added term. Even the brightest sky leaves the old finds untouched.
  const old = planCaveFinds(data, cave, volume)
  expect(old.length).toBeGreaterThan(0)
  for (const level of [0, 1] as const) {
    const g = buildFindGeometry(old, level)
    for (let i = 0; i < g.attrs.length; i += 4) {
      const gain = Math.max(0, -g.attrs[i]) * Math.min(1, g.colors[i / 4 * 3])
      if (gain !== 0) throw new Error('Daylight reached an existing find')
    }
  }
  await initPhysics()
  const mouth = { data, cave, exit: true, ground: new HeightSampler(data), label: 'Alpine exit' }
  const end = cave.exitPortal!, start = end - 16
  for (const [kind, config, name] of VEHICLES) {
    const r = rig(mouth, kind, config, 9.81, start, floorAt(cave, start) + 1.4, false, true)
    r.h.world.createCollider(RAPIER.ColliderDesc.trimesh(vertices.slice(), indices.slice(), RAPIER.TriMeshFlags.FIX_INTERNAL_EDGES)
      .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)).setTranslation(cave.centreX, 0, cave.centreZ))
    expect(drive(r, 1, s => s - end, 10), name).toBeGreaterThanOrEqual(10)
  }
}, 30000)
