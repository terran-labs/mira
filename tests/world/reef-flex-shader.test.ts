import { afterAll, beforeAll, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { mrt, nodeObject, output } from 'three/tsl'
import { createWorld, initPhysics, type RAPIER } from '../../src/core/physics'
import { CurvedVelocity } from '../../src/fx/post/CurvedVelocity'
import { applyPlanet } from '../../src/world/planets'
import { BenthicReef } from '../../src/world/terrain/BenthicReef'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { sharedTerrain } from './sharedTerrain'
import { waterPlantWake } from '../../shared/previewParams'
// Issue 465's preview on, as the beta has it: what these hold is its behaviour.
waterPlantWake.value = 1

/**
 * The soft reef's flex (issue 465) lives in the coral material every polyp coral shares.
 * Bugs this catches: a flex that does not compile on one backend (the whole living reef goes
 * missing), one that takes a vertex input or a varying (WebGPU's limits), and one that makes
 * the motion vectors throw away history for every coral, stony ones included.
 */
let world: RAPIER.World
let reef: BenthicReef
beforeAll(async () => {
  await initPhysics()
  applyPlanet('archipelago', 17)
  world = createWorld(9.81)
  reef = new BenthicReef(new T.Scene(), world, new HeightSampler(sharedTerrain(17, currentTerrainSettings())))
})
afterAll(() => { reef.dispose(); world.free(); applyPlanet('volcanic', 1) })

type Built = { camera: T.Camera; scene: T.Scene; build(): void; vertexShader: string }

it.each([['WGSL', T.WGSLNodeBuilder], ['GLSL', T.GLSLNodeBuilder]] as const)('%s builds the soft reef flex within the same inputs and history', (name, Builder) => {
  const patches = (reef as unknown as { patches: { mesh: T.InstancedMesh }[] }).patches
  const soft = patches.find(p => p.mesh.userData.reefFlex)!.mesh
  const material = soft.material as T.MeshStandardNodeMaterial
  const renderer = new T.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
  // Generate the shaders without a device or a cache of GPU bind groups.
  Object.assign(renderer, { _bindings: undefined })
  renderer.hasFeature = () => false
  const target = new T.RenderTarget(8, 8, { count: 2 })
  target.textures[0].name = 'output'
  target.textures[1].name = 'velocity'
  const vertex = (): string => {
    const builder = new Builder(soft, renderer) as unknown as Built
    builder.camera = new T.PerspectiveCamera()
    builder.scene = new T.Scene()
    builder.build()
    return builder.vertexShader
  }
  const slots = (src: string): number => name === 'WGSL'
    ? (src.match(/@location\(/g) ?? []).length
    : (src.match(/^\s*(?:layout\s*\([^)]*\)\s*)?(?:flat\s+)?(?:in|out)\s+\w+\s+\w+\s*;/gm) ?? []).length
  try {
    for (const velocity of [false, true]) {
      renderer.setRenderTarget(velocity ? target : null)
      renderer.setMRT(velocity ? mrt({ output, velocity: nodeObject(new CurvedVelocity()) }) : null)
      const flexed = vertex()
      const keep = material.positionNode
      material.positionNode = null
      let plain: string
      try { plain = vertex() } finally { material.positionNode = keep }
      expect(flexed.length, 'the flex is in the shader').toBeGreaterThan(plain.length)
      expect(slots(flexed), 'vertex inputs and varyings').toBe(slots(plain))
      expect(slots(flexed), 'slots are counted').toBeGreaterThan(5)
      if (velocity) expect(flexed, 'motion history kept').toContain('vVelPrev')
    }
  } finally { target.dispose() }
})
