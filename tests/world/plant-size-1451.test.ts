import { afterAll, beforeAll, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { params } from '../../shared/params'
import { lavaBankRocks, lavaBankStyle } from '../../shared/previewParams'
import { qualityProfile } from '../../src/core/quality'
import { lodWarmers } from '../../src/world/lod/lodWarm'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { buildGrottoLayout } from '../../src/world/terrain/Grottos'
import { species } from '../../src/world/terrain/mireFlora/flora'
import { MIRE_PHONE_REACH } from '../../src/world/terrain/mireFlora/reach'
import { createGrove } from '../../src/world/terrain/mireFlora/grove'
import { createStarBlooms } from '../../src/world/terrain/starBloom/StarBlooms'
import { ArchipelagoFerns, fernSites } from '../../src/world/terrain/ArchipelagoFerns'
import { ShoreBoulders, SHORE_COBBLE_FAR } from '../../src/world/terrain/ShoreBoulders'
import { LavaBankRocks, plantBankStones } from '../../src/world/terrain/LavaBankRocks'
import { sharedTerrain } from './sharedTerrain'

const saved = params.snapshot('all')
const camera = new T.PerspectiveCamera(60, 1, .1, 1500)
const scene = new T.Scene()
let grove: NonNullable<ReturnType<typeof createGrove>>
let blooms: NonNullable<ReturnType<typeof createStarBlooms>>

function ground(planet: 'swamp' | 'archipelago', seed: number) {
  applyPlanet(planet, seed)
  snapSeaLevel()
  params.set(qualityProfile.def.id, 1)
  return new HeightSampler(sharedTerrain(seed, currentTerrainSettings()))
}

const waiting: (() => void)[] = []
beforeAll(() => {
  const sampler = ground('swamp', 1), normal = new T.Vector3()
  const height = (x: number, z: number) => sampler.heightAt(x, z)
  const caves = buildGrottoLayout(sampler.data, height, (x, z) => 1 - sampler.normalAt(x, z, normal).y,
    () => 0, (x, z) => height(x, z) < 0, 1, 0, .5)
  lodWarmers.set(scene, { worldInView: true, warmHiddenMeshes(meshes, ready) {
    expect(meshes.every(m => !m.visible)).toBe(true)
    waiting.push(ready)
    return () => {}
  } })
  grove = createGrove(scene, sampler, () => 0, caves)!
  blooms = createStarBlooms(scene, sampler, () => 0, [], () => new T.Texture())!
})
afterAll(() => {
  grove?.dispose()
  blooms?.dispose()
  params.applySnapshot(saved)
  snapSeaLevel()
})

type Point = { x: number; y: number; z: number }

// Follow the actual root through changes of mesh and slot. A star flower carries
// its scale in bloomPose, and a cascade fern stands relative to its bank.
function drawn(p: Point) {
  const found: { scale: T.Vector3; share?: number; masked: boolean }[] = []
  scene.traverseVisible(mesh => {
    if (!(mesh instanceof T.InstancedMesh) || /shadow|lobes/.test(mesh.name)) return
    const m = new T.Matrix4(), pose = mesh.geometry.getAttribute('bloomPose')
    for (let i = 0; i < mesh.count; i++) {
      mesh.getMatrixAt(i, m)
      if (Math.hypot(m.elements[12] + mesh.position.x - p.x, m.elements[14] + mesh.position.z - p.z) > .001) continue
      const scale = new T.Vector3().setFromMatrixScale(m)
      if (pose) scale.multiplyScalar(pose.getY(i))
      found.push({ scale, share: mesh.geometry.getAttribute('lodFade')?.getX(i), masked: !!(mesh.material as T.NodeMaterial).maskNode })
    }
  })
  expect(found).toHaveLength(1)
  return found[0]
}

function holds(p: Point, reach: number, update: (eye: T.Vector3) => void, offset = 0) {
  function at(d: number) {
    const eye = new T.Vector3(p.x, p.y, p.z + d + offset)
    update(eye)
    return drawn(p)
  }
  const near = at(5)
  const first = at(reach * .99)
  expect(first.scale.distanceTo(near.scale), 'size at 99% of reach').toBeLessThan(.0001)
  for (const ready of waiting.splice(0)) ready()
  const edge = at(reach * .99), middle = at(reach * .8)
  expect(near.masked || middle.masked).toBe(false)
  expect(edge.masked).toBe(true)
  expect(edge.share).toBeGreaterThan(0)
  expect(edge.share).toBeLessThan(1)
  expect(edge.scale.distanceTo(near.scale)).toBeLessThan(.0001)
  expect(middle.scale.distanceTo(near.scale)).toBeLessThan(.0001)
}

it.each([...species, 'ripple', 'catcher'])('keeps a Mire %s at full size through the last screen pixels', kind => {
  const p = grove.sites.find(s => s.kind === kind) ?? grove.cups!.items.find(s => s.p.kind === kind)!.p
  holds(p, MIRE_PHONE_REACH, eye => grove.update(.016, eye, 1))
})

it('keeps the star bloom at full size', () => {
  holds(blooms.sites[0], MIRE_PHONE_REACH, eye => blooms.update(.016, eye, undefined, 1))
})

it('keeps the cascade fern at full size', () => {
  const sampler = ground('archipelago', 8526)
  const ferns = new ArchipelagoFerns(scene, sampler, camera)
  try {
    holds(fernSites(sampler)[0][0], 380, eye => {
      camera.position.copy(eye)
      ferns.update(.016)
    })
  } finally { ferns.dispose() }
})

it.each([0, 1] as const)('keeps shore stone kind %i at full size', kind => {
  const stones = new ShoreBoulders(scene)
  const p = { kind, form: 0 as const, x: 4, y: 0, z: 4, yaw: 0, pitch: 0, roll: 0, sx: 1.2, sy: .7, sz: 1,
    radius: 1, rank: 0, solid: !kind }
  stones.setDrawDistance(260)
  stones.rebuild([p], 2048)
  try { holds(p, kind ? SHORE_COBBLE_FAR : 260, eye => stones.update(eye, .016), p.radius) }
  finally { stones.dispose() }
})

it('keeps lava stones at full size', () => {
  params.set(lavaBankStyle.def.id, 3)
  params.set(lavaBankRocks.def.id, 1)
  const stones = new LavaBankRocks(scene)
  const banks = { strips: [], discs: [{ x: 0, z: 0, radius: 8, surface: 1 }], worldSize: 2048 }
  const land = { size: 2048, heightAt: () => 0, roadDistanceAt: () => 1e6 }
  const p = plantBankStones(banks, land, 1)[0]
  stones.rebuild(banks, land, 1)
  try {
    holds(p, Math.min(230, 330 * Math.max(p.sx, p.sy, p.sz)), eye => {
      camera.position.copy(eye)
      camera.updateMatrixWorld()
      stones.update(.016, camera)
    })
  } finally { stones.dispose() }
})
