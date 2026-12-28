import { expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { canonicalNameSeed, canonicalSeed } from '../../shared/publicWorldIdentity'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { generateTerrain } from '../../src/world/terrain/generate'
import { sealSeam } from '../../src/world/terrain/sampler'
import { applyRealHoleOpenings } from '../../src/world/terrain/caves/realHoles'
import { CaveJob, type CaveFull } from '../../src/world/terrain/caves/caveWorkerJob'
import { WorkerCaves } from '../../src/world/terrain/caves/caveWorkerClient'
import { buildCavernVolume, nearVoxel } from '../../src/world/terrain/caves/cavernVolume'
import { CavernWondersObject, caveDripstoneDensity, planCavernWonders, wonderLodForCurrentQuality } from '../../src/world/terrain/caves/formations'
import { buildGreatHall } from '../../src/world/terrain/caves/formations/greatHall'
import { canGrowHall, type HallVolume } from '../../src/world/terrain/caves/formations/hallStone'
import { buildSpeleothems } from '../../src/world/terrain/caves/formations/speleothems'
import { WonderBuilder } from '../../src/world/terrain/caves/formations/types'

it('keeps the same rooted stones when a driver changes detail on the way to a hall', async () => {
  const seed = canonicalSeed('desert')
  applyPlanet('desert', seed, { fresh: true, resetWorld: true, nameSeed: canonicalNameSeed('desert') })
  snapSeaLevel()
  const data = generateTerrain(seed, currentTerrainSettings())
  sealSeam(data)
  applyRealHoleOpenings(data)
  const size = (c: NonNullable<typeof data.caverns>[number]) => c.chamberLong * c.chamberWide * c.chamberHeight
  const cave = data.caverns!.filter(canGrowHall).sort((a, b) => size(b) - size(a))[0]
  const index = data.caverns!.indexOf(cave)
  const lod = wonderLodForCurrentQuality(), density = caveDripstoneDensity.value
  const volume = buildCavernVolume(data, cave, nearVoxel(cave))
  const plan = planCavernWonders(data, cave, volume)
  const bd = new WonderBuilder()
  buildSpeleothems(bd, cave, plan.speleothems, plan.palette, lod, volume.rock)
  expect(buildGreatHall(bd, cave, plan.palette, lod, volume.rock)).toBeTruthy()
  const want = bd.data()

  const old = { lod, density: density / 2 }
  const port = new class extends EventTarget {
    sent?: CaveFull
    postMessage(message: CaveFull) { this.sent = message }
  }()
  const page = new WorkerCaves(port, 1, data)
  page.wantFull(data, cave, null)
  const emit = (data: unknown) => port.dispatchEvent(new MessageEvent('message', { data }))
  emit({ caves: 1, world: 'desert', voxel: 1, index, volume, hall: old })
  expect(page.hasFull(data, cave)).toBe(false)
  const detached = await new Promise<boolean>((resolve, reject) => {
    const job = new CaveJob((m, transfer) => {
      if (!('index' in m) || m.voxel !== 1) return
      job.end()
      if ('error' in m) { reject(new Error(m.error)); return }
      const src = m.volume.hall
      if (!src) { reject(new Error('Missing hall')); return }
      emit(structuredClone(m, { transfer }))
      resolve([src.positions, src.normals, src.indices, src.rockData, src.fill, src.mouth].every(a => a.byteLength === 0))
    })
    job.start(1, 'desert', data)
    job.full(1, index, old)
    job.full(1, index, port.sent!.hall)
  })
  expect(detached).toBe(true)
  const got = page.takeFull(data, cave) as HallVolume
  const stone = got.hall!
  expect([stone.lod, stone.density]).toEqual([lod, density])
  const material = new THREE.MeshBasicMaterial()
  const host = new THREE.Mesh(new THREE.BufferGeometry(), material)
  const object = new CavernWondersObject(planCavernWonders(data, cave, got), material, 0, 0, true, lod, [], got, host)
  const g = object.levelMeshes[0].geometry
  for (const [name, actual, expected] of [
    ['position', stone.positions, want.positions], ['normal', stone.normals, want.normals],
    ['index', stone.indices, want.indices], ['cavernData', stone.rockData, new Float32Array(bd.rockData)],
    ['caveFill', stone.fill, new Float32Array(bd.fill)], ['caveMouth', stone.mouth, new Float32Array(bd.mouth)],
  ] as const) {
    expect(Buffer.from(actual.buffer).equals(Buffer.from(expected.buffer)), name).toBe(true)
    expect((name === 'index' ? g.index! : g.getAttribute(name)).array).toBe(actual)
  }
  object.dispose()
  host.geometry.dispose()
  material.dispose()
  page.close()
}, 30_000)
