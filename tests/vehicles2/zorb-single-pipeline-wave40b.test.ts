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
import { glowsFadedWithWater } from '../../src/world/water/glowSight'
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
  it('holds one silhouette across water and fold, including after reuse by a nearer driver', () => {
    const shield = new ZorbShield(new THREE.Scene())
    try {
      const close = shield.mesh.geometry
      for (const level of [0, 1, 2] as const) {
        shield.setDetail(level)
        let triangles = 0
        for (const part of [shield.mesh, shield.morph, shield.beyond, shield.morphBeyond]) {
          expect(part.geometry).toBe(shield.mesh.geometry)
          triangles += part.geometry.index!.count / 3
        }
        expect(triangles).toBeGreaterThan(0)
        expect(triangles).toBeLessThanOrEqual([12000, 2500, 500][level])
      }
      shield.resetForPool()
      expect(shield.mesh.geometry).toBe(close)
    } finally {
      shield.dispose()
    }
  })

  it('shares one zorb-shield material across shield, morph, and beyond-water meshes with clean userData tagging', () => {
    const scene = new THREE.Scene()
    const zorb = new ZorbShield(scene)
    try {
      expect(zorb.mesh.material).toBe(zorb.morph.material)
      expect(zorb.mesh.material).toBe(zorb.beyond.material)
      expect(zorb.mesh.material).toBe(zorb.morphBeyond.material)
      expect(zorb.mesh.geometry).toBe(zorb.morph.geometry)
      expect(zorb.mesh.geometry).toBe(zorb.beyond.geometry)
      expect(zorb.mesh.geometry).toBe(zorb.morphBeyond.geometry)

      const mat = zorb.mesh.material as THREE.MeshBasicNodeMaterial
      expect(mat.name).toBe('zorb-shield')
      expect(mat.transparent).toBe(true)
      expect(mat.depthWrite).toBe(false)
      expect(mat.side).toBe(THREE.DoubleSide)
      expect(mat.fog).toBe(false)
      expect(mat.forceSinglePass).toBe(true)
      expect(mat.blending).toBe(THREE.CustomBlending)
      expect(mat.blendSrc).toBe(THREE.OneFactor)
      expect(mat.blendDst).toBe(THREE.OneMinusSrcAlphaFactor)
      expect(mat.blendSrcAlpha).toBe(THREE.OneFactor)
      expect(mat.blendDstAlpha).toBe(THREE.OneMinusSrcAlphaFactor)
      expect(glowsFadedWithWater.get(mat)).toBe('premultiplied')

      expect(zorb.mesh.name).toBe('zorb-shield')
      expect(zorb.morph.name).toBe('zorb-morph')
      expect(Boolean(zorb.mesh.userData.zorbMorph)).toBe(false)
      expect(Boolean(zorb.beyond.userData.zorbMorph)).toBe(false)
      expect(zorb.morph.userData.zorbMorph).toBe(true)
      expect(zorb.morphBeyond.userData.zorbMorph).toBe(true)

      const morphMatNames: string[] = []
      zorb.mesh.traverse(obj => {
        if (!(obj instanceof THREE.Mesh)) return
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material]
        for (const m of mats) if (m.name.includes('zorb-morph')) morphMatNames.push(m.name)
      })
      expect(morphMatNames).toEqual([])
    } finally {
      zorb.dispose()
    }
  })

  it('compiles cleanly in WGSL (f16 & f32) and GLSL with 0 scope errors, far under the two old shaders together', () => {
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

      // Hardware f16 path emits f16 simplex; f32 path omits f16.
      expect(wgslF16.fragment).toContain('enable f16;')
      expect(wgslF16.fragment).toContain('simplex3F16')
      expect(wgslF32.fragment).not.toContain('enable f16;')

      // Unified fragment shader keeps one fwidth() call (for style-2 lattice) in uniform control flow.
      expect(wgslF16.fragment.match(/fwidth\(/g)?.length).toBe(1)

      // Old 2-material totals (v26.12.1404):
      //   WGSL f16: 36,966 + 38,422 = 75,388 B  -> unified ~52.7 KB (-22.7 KB, -30.1%)
      //   WGSL f32: 40,628 + 41,712 = 82,340 B  -> unified ~56.8 KB (-25.6 KB, -31.1%)
      //   GLSL:     35,918 + 36,894 = 72,812 B  -> unified ~50.7 KB (-22.1 KB, -30.4%)
      const f16Total = wgslF16.vertex.length + wgslF16.fragment.length
      const f32Total = wgslF32.vertex.length + wgslF32.fragment.length
      const glslTotal = glsl.vertex.length + glsl.fragment.length
      // The caps hold that one shader does the work of two, with room for the water code it shares with every
      // other see-through thing to grow a little: a second copy of the shield would be tens of thousands over.
      expect(f16Total).toBeLessThan(56_000)
      expect(f32Total).toBeLessThan(60_000)
      expect(glslTotal).toBeLessThan(54_000)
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
