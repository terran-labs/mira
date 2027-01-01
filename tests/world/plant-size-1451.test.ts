import { afterAll, beforeAll, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { params } from '../../shared/params'
import { lavaBankRocks, lavaBankStyle } from '../../shared/previewParams'
import { drain } from '../../src/core/sliced'
import { GroundTiles } from '../../src/world/terrain/groundTiles'
import { qualityProfile } from '../../src/core/quality'
import { lodWarmers } from '../../src/world/lod/lodWarm'
import { lodFadeSeconds } from '../../src/world/lod/lodTransitions'
import { applyPlanet } from '../../src/world/planets'
import { snapSeaLevel } from '../../src/world/seaLevel'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { buildGrottoLayout } from '../../src/world/terrain/Grottos'
import { species } from '../../src/world/terrain/mireFlora/flora'
import { MIRE_PHONE_REACH } from '../../src/world/terrain/mireFlora/reach'
import { MireFlora } from '../../src/world/terrain/mireFlora/MireFlora'
import { createGrove } from '../../src/world/terrain/mireFlora/grove'
import { createStarBlooms, freeBloomSkin, type BloomSkin } from '../../src/world/terrain/starBloom/StarBlooms'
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
  return found
}

function holds(p: Point, reach: number, update: (eye: T.Vector3, dt: number) => void, offset = 0, handover = false) {
  function at(d: number) {
    const eye = new T.Vector3(p.x, p.y, p.z + d + offset)
    update(eye, .016)
    // The camera jumps across up to two levels. Check the settled batch.
    if (handover) for (let i = 0; i < 2; i++) update(eye, lodFadeSeconds.value)
    const parts = drawn(p)
    expect(parts).toHaveLength(1)
    return parts[0]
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
  if (handover) {
    const eye = new T.Vector3(p.x, p.y, p.z + 2)
    update(eye, .016)
    update(eye, lodFadeSeconds.value / 2)
    const pair = drawn(p)
    expect(pair).toHaveLength(2)
    expect(pair.every(m => m.masked)).toBe(true)
    expect(pair.map(m => m.share).sort()).toEqual([-1.5, .5])
  }
}

it.each([...species, 'ripple', 'catcher'])('keeps a Mire %s at full size through the last screen pixels', kind => {
  const p = grove.sites.find(s => s.kind === kind) ?? grove.cups!.items.find(s => s.p.kind === kind)!.p
  holds(p, MIRE_PHONE_REACH, (eye, dt) => grove.update(dt, eye, 1), 0, true)
})

it('keeps the star bloom at full size', () => {
  holds(blooms.sites[0], MIRE_PHONE_REACH, (eye, dt) => blooms.update(dt, eye, undefined, 1), 0, true)
})

// A stroke used to drop the queued mesh or build a fresh graph in sight.
it('keeps the same Mire meshes through a flood during warmup and undo after it', async () => {
  const sampler = ground('swamp', 1), made = sampler.data, view = new T.Scene()
  const pending = new Map<() => void, T.Mesh[]>()
  lodWarmers.set(view, { worldInView: true, warmHiddenMeshes(meshes, ready) {
    pending.set(ready, meshes)
    return () => { pending.delete(ready) }
  } })
  const height = (x: number, z: number) => sampler.heightAt(x, z), normal = new T.Vector3()
  const caves = buildGrottoLayout(made, height, (x, z) => 1 - sampler.normalAt(x, z, normal).y,
    () => 0, (x, z) => height(x, z) < 0, 1, 0, .5)
  const root = grove.sites.find(p => p.kind === 'crown')!
  const water = (x: number, z: number, data: typeof made) =>
    data.made && Math.hypot(x - root.x, z - root.z) < 2 ? root.y + 5 : 0
  const eye = new T.PerspectiveCamera(60, 1, .1, 1500)
  eye.position.set(root.x, root.y, root.z + MIRE_PHONE_REACH * .99)
  const flora = new MireFlora(view, sampler, eye, () => true, () => caves, water, () => 1)
  const kept: { skin?: BloomSkin } = {}
  const flowers = () => createStarBlooms(view, sampler, water, [], () => new T.Texture(), undefined, undefined, kept)!
  let bed = flowers()
  const frame = () => { flora.update(.016); bed.update(.016, eye.position, undefined, 1) }
  const reshape = (data: typeof made) => {
    sampler.data = data
    flora.reseat()
    bed.dispose()
    bed = flowers()
    frame()
  }
  const meshes = () => view.children.filter(m => m instanceof T.InstancedMesh)
  const atRoot = () => meshes().find(m => {
    if (!m.visible || !m.name.includes(' crown ')) return false
    const a = m.instanceMatrix.array
    for (let i = 0; i < m.count; i++) if (Math.hypot(a[i * 16 + 12] - root.x, a[i * 16 + 14] - root.z) < .001) return true
    return false
  })
  try {
    flora.prepareCoveredDraw()
    await flora.warmCpuDuringBatch(async () => {})
    const covered = new Set([...flora.precompileMeshes(), ...bed.precompileMeshes(eye)].map(m => m.material))
    frame()
    // Confirmations in play must use materials already seen under cover.
    for (const group of pending.values()) for (const mesh of group) expect(covered.has(mesh.material), mesh.name).toBe(true)
    const original = new Map(meshes().map(mesh => [mesh, mesh.material]))
    const sameDraws = () => {
      expect(meshes()).toHaveLength(original.size)
      for (const mesh of meshes()) expect(mesh.material, mesh.name).toBe(original.get(mesh))
    }
    expect(atRoot()?.name).toContain(' crown ')
    expect(atRoot()?.name).not.toContain(' edge')
    const queued = [...pending.keys()]
    expect(queued.length).toBeGreaterThan(0)
    // Poured where the crown stands: the trees ask the world's own water, the pads the water of the moment.
    reshape({ ...made, made, lava: { ...made.lava, pools: [...made.lava.pools, { player: true, x: root.x, z: root.z, radius: 2, surface: root.y + 5 }] } })
    sameDraws()
    expect(atRoot()).toBeUndefined()
    expect([...pending.keys()]).toEqual(queued)
    for (const [ready, group] of pending) {
      expect(group.every(m => m.parent === view && !m.visible && (m as T.InstancedMesh).count > 0)).toBe(true)
      ready()
    }
    frame()
    reshape(made)
    sameDraws()
    expect(atRoot()?.name).toContain(' edge')
    // Leave a second entry before discovery finishes. No old mesh may stay in the queue.
    flora.rebuild()
    flora.prepareCoveredDraw()
    await flora.warmCpuDuringBatch(async () => {})
    frame()
    expect([...pending.keys()].some(fn => !queued.includes(fn))).toBe(true)
  } finally {
    flora.dispose()
    bed.dispose()
    freeBloomSkin(kept.skin)
  }
  expect(pending.size).toBe(0)
  expect(view.children).toHaveLength(0)
})

function keepsBatch(group: T.Object3D, reshape: () => void) {
  const edges = () => group.children.filter(m => m instanceof T.InstancedMesh && m.name.endsWith(' edge'))
  const before = edges()
  expect(before.length).toBeGreaterThan(0)
  reshape()
  expect(edges().map(m => m.uuid)).toEqual(before.map(m => m.uuid))
}

it('keeps the cascade fern at full size', () => {
  const sampler = ground('archipelago', 8526)
  const ferns = new ArchipelagoFerns(scene, sampler, camera)
  try {
    ferns.prepareCoveredDraw()
    const edges = [...ferns.precompileMeshes()].filter(m => m.name.endsWith(' edge'))
    expect(edges).toHaveLength(1)
    expect(edges[0].parent).toBeTruthy()
    expect((edges[0] as T.InstancedMesh).count).toBeGreaterThan(0)
    expect((edges[0].material as T.MeshStandardNodeMaterial).maskNode).toBeTruthy()
    holds(fernSites(sampler)[0][0], 380, (eye, dt) => {
      camera.position.copy(eye)
      ferns.update(dt)
    }, 0, true)
    keepsBatch([...ferns.precompileMeshes()][0].parent!, () => ferns.rebuild(true))
  } finally { ferns.dispose() }
})

it.each([0, 1] as const)('keeps shore stone kind %i at full size', kind => {
  const stones = new ShoreBoulders(scene)
  const p = { kind, form: 0 as const, x: 4, y: 0, z: 4, yaw: 0, pitch: 0, roll: 0, sx: 1.2, sy: .7, sz: 1,
    radius: 1, rank: 0, solid: !kind }
  stones.setDrawDistance(260)
  stones.rebuild([p], 2048)
  try {
    holds(p, kind ? SHORE_COBBLE_FAR : 260, eye => stones.update(eye, .016), p.radius)
    keepsBatch(stones.group, () => {
      stones.rebuild([], 2048)
      stones.rebuild([p], 2048)
    })
  } finally { stones.dispose() }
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
    keepsBatch(stones.group, () => {
      const edit = new GroundTiles(land.size)
      drain(stones.rebuildSteps({ ...banks, discs: [] }, land, 1, edit))
      drain(stones.rebuildSteps(banks, land, 1, edit))
    })
  } finally { stones.dispose() }
})
