/**
 * Wave 40B (#151, #445): Unify `zorb-shield` and `zorb-morph` into ONE shared
 * `zorb-shield` MeshBasicNodeMaterial pipeline (-1 universal native pipeline on
 * every world, ~22.7 KB WGSL f16 / ~25.6 KB WGSL f32 / ~22.1 KB GLSL saved).
 */
import * as THREE from 'three/webgpu'
import { afterEach, describe, expect, it } from 'vitest'
import type { CoveredWarm, Game } from '../../src/core/Game'
import { shaderF16Enabled } from '../../src/core/shaderF16'
import { ZorbShield, warmZorbShields } from '../../src/vehicles/zorb'
import { shaderScopeErrors, validateShaderMesh } from '../lib/shaderScope'

type Built = {
  scene: THREE.Scene
  camera: THREE.Camera
  lightsNode: THREE.LightsNode
  build(): void
  fragmentShader: string
  vertexShader: string
}

function buildStagesWithF16(
  mesh: THREE.Mesh,
  Builder: typeof THREE.WGSLNodeBuilder | typeof THREE.GLSLNodeBuilder,
  hasF16: boolean,
): { vertex: string; fragment: string } {
  const renderer = new THREE.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
  Object.assign(renderer, { _bindings: undefined })
  Object.assign(renderer.backend, { renderer })
  renderer.hasFeature = (name: string) => hasF16 && name === 'shader-f16'
  ;(renderer as unknown as { hasCompatibility: () => boolean }).hasCompatibility = () => false
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(), sky = new THREE.HemisphereLight()
  let top: THREE.Object3D = mesh
  while (top.parent) top = top.parent
  scene.add(top, sky)
  try {
    const b = new Builder(mesh, renderer) as unknown as Built
    b.scene = scene
    b.camera = camera
    b.lightsNode = new THREE.LightsNode().setLights([sky])
    b.build()
    return { vertex: b.vertexShader, fragment: b.fragmentShader }
  } finally {
    scene.remove(top)
  }
}

afterEach(() => {
  shaderF16Enabled.value = true
})

describe('Wave 40B: unified single-pipeline zorb-shield (#151, #445)', () => {
  it('compiles cleanly in WGSL (f16 & f32) and GLSL with 0 scope errors', () => {
    const scene = new THREE.Scene()
    const zorb = new ZorbShield(scene)
    try {
      expect(validateShaderMesh(zorb.mesh)).toEqual([])
      expect(validateShaderMesh(zorb.morph)).toEqual([])

      const wgslF16 = buildStagesWithF16(zorb.mesh, THREE.WGSLNodeBuilder, true)
      const wgslF32 = buildStagesWithF16(zorb.mesh, THREE.WGSLNodeBuilder, false)
      const glsl = buildStagesWithF16(zorb.mesh, THREE.GLSLNodeBuilder, false)

      expect(shaderScopeErrors(wgslF16.vertex, wgslF16.fragment, 'wgsl')).toEqual([])
      expect(shaderScopeErrors(wgslF32.vertex, wgslF32.fragment, 'wgsl')).toEqual([])
      expect(shaderScopeErrors(glsl.vertex, glsl.fragment, 'glsl')).toEqual([])
    } finally {
      zorb.dispose()
    }
  })

  it('warms one unified zorb-shield mesh in precompileMeshes and warmCovered with safe ref-counted disposal', async () => {
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera()
    const game = { scene, camera } as unknown as Game
    const warmSystem = warmZorbShields(game)
    const zorb = new ZorbShield(scene)
    try {
      const pre = [...warmSystem.precompileMeshes!()]
      expect(pre).toHaveLength(1)
      expect(pre[0].material).toBe(zorb.mesh.material)
      expect((pre[0].material as THREE.Material).name).toBe('zorb-shield')
      // Subsequent precompileMeshes() call still yields the pooled shield for the live postChain draw (#408).
      expect([...warmSystem.precompileMeshes!()]).toEqual(pre)

      const first = [...warmSystem.precompileFirstMeshes!()]
      const quality = [...warmSystem.precompileQualityMeshes!()]
      expect(first).toHaveLength(1)
      expect(quality).toHaveLength(1)
      expect(first[0].material).toBe(zorb.mesh.material)
      expect(quality[0].material).toBe(zorb.mesh.material)

      const drawn: { key?: string; material: THREE.Material | THREE.Material[] }[] = []
      const warm: CoveredWarm = {
        yieldFrame: async () => {},
        draw: (_kind, root, key) => {
          if (root instanceof THREE.Mesh) drawn.push({ key, material: root.material })
        },
      }
      await warmSystem.warmCovered!(warm)
      expect(drawn).toHaveLength(1)
      expect(drawn[0].key).toBe('zorb:1:0')
      expect(drawn[0].material).toBe(zorb.mesh.material)

      // Disposing the shield while warmZorbShields holds a lease keeps the shared material alive.
      zorb.dispose()
      zorb.dispose() // double-dispose is a safe no-op
      const zorb2 = new ZorbShield(scene)
      expect(zorb2.mesh.material).toBe(pre[0].material)
      zorb2.dispose()
    } finally {
      warmSystem.dispose?.()
      warmSystem.dispose?.() // double-dispose is a safe no-op
    }

    // After all leases release, a new ZorbShield allocates a clean fresh shared material.
    const fresh = new ZorbShield(scene)
    try {
      expect((fresh.mesh.material as THREE.Material).name).toBe('zorb-shield')
      expect(fresh.mesh.material).toBe(fresh.morph.material)
    } finally {
      fresh.dispose()
    }
  })
})
