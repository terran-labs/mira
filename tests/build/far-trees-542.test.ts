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
  const planted = (d: TerrainData) => {
    const trees = new Trees(scene, new HeightSampler(d), new THREE.PerspectiveCamera(), new RAPIER.World({ x: 0, y: -9.81, z: 0 }))
    trees.setRenderer(() => renderer)
    return trees
  }
  const entered = planted(plain)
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
    entered.dispose()
    const before = drawn, trees = planted(cut)
    trees.rebuild()
    expect(far()?.geometry.instanceCount, 'far trees drawn as pictures').toBeGreaterThan(1000)
    expect(drawn, 'bakes in view').toBe(before)
    trees.dispose()
  })
})
