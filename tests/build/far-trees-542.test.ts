/**
 * The far trees after a brush stroke (#542).
 *
 * The bug this catches: past about 170 m a tree is a picture, baked behind the loading cover. A stroke plants
 * the forest again in view, where nothing bakes, so every far tree stayed a mesh from then on: thin or missing
 * on the hills, and thousands of meshes a frame until the next world.
 */
import { afterAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { RAPIER, initPhysics } from '../../src/core/physics'
import { applyPlanet } from '../../src/world/planets'
import { SPECIES, TREE_STRIDE } from '../../src/world/terrain/forest'
import { generateTerrain, type TerrainData } from '../../src/world/terrain/generate'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { SCATTER, type ScatterStamp } from '../../src/world/terrain/scatter'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { Trees } from '../../src/world/terrain/trees'

const SEED = 6
const world = (scatter?: ScatterStamp[]): TerrainData => {
  const d = generateTerrain(SEED, currentTerrainSettings(), scatter && { scatter })
  sealSeam(d)
  return d
}
const REDWOODS = new Set<number>([SPECIES.redwood, SPECIES.redwoodYoung, SPECIES.redwoodLog, SPECIES.redwoodStump])
/** The world with only the trees `keep` says, each still with its own look: what felling the rest leaves. */
function felled(d: TerrainData, keep: (species: number) => boolean): TerrainData {
  const trees: number[] = [], slots: number[] = []
  for (let i = 0, j = 0; i < d.trees.length; i += TREE_STRIDE, j++) if (keep(d.trees[i + 4])) { trees.push(...d.trees.subarray(i, i + TREE_STRIDE)); slots.push(d.treeOriginalSlots?.[j] ?? j) }
  return { ...d, trees: Float32Array.from(trees), treeOriginalSlots: Uint16Array.from(slots), treePlan: d.treePlan ?? d.trees }
}

describe('the far trees of an Alpine world', async () => {
  await initPhysics()
  applyPlanet('alpine', SEED, { fresh: true })
  let drawn = 0
  const renderer = {
    autoClear: true, getRenderTarget: () => null, getClearColor: (c: THREE.Color) => c.setHex(0), getClearAlpha: () => 1,
    setClearColor: () => {}, setRenderTarget: () => {}, render: () => { drawn++ },
  } as unknown as THREE.WebGPURenderer
  const plain = world(), scene = new THREE.Scene()
  const far = () => scene.getObjectByName('Conifer impostors') as THREE.Mesh<THREE.InstancedBufferGeometry> | undefined
  const ground = new HeightSampler(plain)
  const entered = new Trees(scene, ground, new THREE.PerspectiveCamera(), new RAPIER.World({ x: 0, y: -9.81, z: 0 }))
  entered.setRenderer(() => renderer)
  entered.rebuild()
  entered.prepareCoveredDraw()
  afterAll(() => entered.dispose())

  it('are pictures once the world is entered', () => {
    expect(drawn, 'baked behind the cover').toBeGreaterThan(0)
    expect(far()?.geometry.instanceCount).toBeGreaterThan(1000)
  })

  it('are pictures again after a stroke replants them in view, with nothing drawn for it', () => {
    const before = drawn, { material, geometry: { instanceCount } } = far()!
    entered.rebuild()
    expect(far()?.geometry.instanceCount, 'far trees drawn as pictures').toBe(instanceCount)
    expect(far()!.material, 'the material that is compiled already').toBe(material)
    expect(drawn, 'bakes in view').toBe(before)
  })

  it('are pictures still when somebody has cleared every redwood', () => {
    const giants: ScatterStamp[] = []
    for (let i = 0; i < plain.trees.length; i += TREE_STRIDE) {
      const x = plain.trees[i], z = plain.trees[i + 2]
      if (REDWOODS.has(plain.trees[i + 4]) && !giants.some(g => Math.hypot(g.x - x, g.z - z) < 40)) giants.push({ k: SCATTER.clear, x, z, r: 60, d: 1, s: 1 })
    }
    expect(giants.length, 'redwoods to clear').toBeGreaterThan(0)
    const cut = world(giants)
    for (let i = 4; i < cut.trees.length; i += TREE_STRIDE) expect(REDWOODS.has(cut.trees[i]), 'a redwood left standing').toBe(false)
    const before = drawn
    ground.data = cut
    entered.rebuild()
    expect(far()?.geometry.instanceCount, 'far trees drawn as pictures').toBeGreaterThan(1000)
    expect(drawn, 'bakes in view').toBe(before)
  })

  it('stand beside a log left behind by the last redwood, which still has its model', () => {
    const before = drawn
    ground.data = felled(plain, species => species === SPECIES.redwoodLog || !REDWOODS.has(species))
    expect(() => { entered.rebuild(); entered.update() }).not.toThrow()
    expect(far()?.geometry.instanceCount, 'far trees drawn as pictures').toBeGreaterThan(1000)
    expect(drawn, 'bakes in view').toBe(before)
  })

  it('are pictures when a world entered without its redwoods gets them back in view', () => {
    const scene2 = new THREE.Scene(), bare = new HeightSampler(felled(plain, species => !REDWOODS.has(species)))
    const returned = new Trees(scene2, bare, new THREE.PerspectiveCamera(), new RAPIER.World({ x: 0, y: -9.81, z: 0 }))
    try {
      returned.setRenderer(() => renderer)
      returned.rebuild()
      returned.prepareCoveredDraw()
      const before = drawn
      bare.data = plain
      returned.rebuild()
      const pictures = scene2.getObjectByName('Conifer impostors') as THREE.Mesh<THREE.InstancedBufferGeometry> | undefined
      expect(pictures?.geometry.instanceCount, 'far trees drawn as pictures').toBeGreaterThan(1000)
      expect(drawn, 'bakes in view').toBe(before)
    } finally { returned.dispose() }
  })
})
