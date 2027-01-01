import { describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { Fn, positionLocal, positionWorld, vec3 } from 'three/tsl'
import { buildBedTexture } from '../../src/world/water/surface'
import { beyondSurfaceNode, seaSurfaceNode, setWaterSplitBed, surfaceOffsetNode, waterHalfWeight } from '../../src/world/water/sideOfSurface'
import { drawnPadLift, drawnWaterLift } from '../../src/world/water/drawnWaterLift'
import { lensBlend } from '../../src/world/water/drawnSurface'
import { RibbonBatch } from '../../src/vehicles/effects/RibbonBatch'
import { ParticleBatch } from '../../src/vehicles/effects/ParticleBatch'
import { dustSprite, tyreMarkAlpha } from '../../src/vehicles/effects/sprites'
import { shaderScopeErrors } from '../lib/shaderScope'

function buildDetailed(
  mesh: THREE.Mesh,
  lang: 'wgsl' | 'glsl',
  f16: boolean,
): {
  vertex: string
  fragment: string
  renderBindings: Array<{ visibility: number }> | undefined
} {
  const renderer = new THREE.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
  Object.assign(renderer, { _bindings: undefined })
  Object.assign(renderer.backend, { renderer })
  renderer.hasFeature = (feature: string) => f16 && feature === 'shader-f16'
  ;(renderer as unknown as { hasCompatibility: () => boolean }).hasCompatibility = () => false
  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera()
  const sky = new THREE.HemisphereLight()
  const prev = mesh.parent
  scene.add(mesh, sky)
  try {
    const Builder = lang === 'wgsl' ? THREE.WGSLNodeBuilder : THREE.GLSLNodeBuilder
    const b = new Builder(mesh, renderer) as unknown as {
      scene: THREE.Scene
      camera: THREE.Camera
      lightsNode: THREE.LightsNode
      build(): void
      vertexShader: string
      fragmentShader: string
      getBindings(): Array<{ name: string; bindings: Array<{ visibility: number }> }>
    }
    b.scene = scene
    b.camera = camera
    b.lightsNode = new THREE.LightsNode().setLights([sky])
    b.build()
    const renderGroup = lang === 'wgsl' ? b.getBindings().find(g => g.name === 'render') : undefined
    return { vertex: b.vertexShader, fragment: b.fragmentShader, renderBindings: renderGroup?.bindings }
  } finally {
    scene.remove(mesh)
    if (prev) prev.add(mesh)
  }
}

describe('sideOfSurface swellHeightNode de-unroll (Wave 41A, #151)', () => {
  it('compiles every caller of the water split in WGSL and GLSL, with its uniforms visible to both stages', () => {
    const bed = buildBedTexture({ heights: new Float32Array(16).fill(-20), resolution: 4, size: 2048 }, 0)
    setWaterSplitBed(bed)

    const geo = new THREE.BoxGeometry(2, 2, 2)
    const fragMat = new THREE.MeshBasicNodeMaterial({ transparent: true })
    fragMat.opacityNode = beyondSurfaceNode(positionWorld)
    const fragMesh = new THREE.Mesh(geo, fragMat)

    const vertMat = new THREE.MeshBasicNodeMaterial({ transparent: true })
    vertMat.positionNode = positionLocal.add(vec3(0, waterHalfWeight(positionWorld, 'auto'), 0))
    const vertMesh = new THREE.Mesh(geo, vertMat)

    const surfOffMat = new THREE.MeshBasicNodeMaterial({ transparent: true })
    surfOffMat.opacityNode = surfaceOffsetNode(positionWorld).y.clamp(0, 1)
    const surfOffMesh = new THREE.Mesh(geo, surfOffMat)

    const dualMat = new THREE.MeshBasicNodeMaterial({ transparent: true })
    dualMat.positionNode = positionLocal.add(vec3(0, seaSurfaceNode(positionWorld.xz, positionWorld.y).mul(0.01), 0))
    dualMat.opacityNode = beyondSurfaceNode(positionWorld)
    const dualMesh = new THREE.Mesh(geo, dualMat)

    // What floats on the drawn water (lily pads, #1011) asks by place alone, never by height.
    const floatMat = new THREE.MeshBasicNodeMaterial()
    floatMat.positionNode = Fn(() => positionLocal.add(vec3(0, drawnWaterLift(positionWorld.xz), 0)))()
    const floatMesh = new THREE.Mesh(geo, floatMat)
    const padMat = new THREE.MeshBasicNodeMaterial()
    padMat.positionNode = Fn(() => positionLocal.add(vec3(0, drawnPadLift(positionWorld.xz, lensBlend.oneMinus()).x, 0)))()
    const padMesh = new THREE.Mesh(geo, padMat)

    const skid = new RibbonBatch(32, tyreMarkAlpha, false, 1)
    const trail = new RibbonBatch(32, undefined, true, 1, { facing: true })
    const particles = new ParticleBatch(32, dustSprite, false)

    try {
      const cases: Array<{ name: string; mesh: THREE.Mesh; stages: Array<'vertex' | 'fragment'>; singleRenderUbo: boolean }> = [
        { name: 'frag-beyond', mesh: fragMesh, stages: ['fragment'], singleRenderUbo: true },
        { name: 'vert-halfWeight', mesh: vertMesh, stages: ['vertex'], singleRenderUbo: true },
        { name: 'frag-surfOffset', mesh: surfOffMesh, stages: ['fragment'], singleRenderUbo: true },
        { name: 'dual-stage', mesh: dualMesh, stages: ['vertex', 'fragment'], singleRenderUbo: true },
        { name: 'vert-afloat', mesh: floatMesh, stages: ['vertex'], singleRenderUbo: false },
        { name: 'vert-pad', mesh: padMesh, stages: ['vertex'], singleRenderUbo: false },
        { name: 'vehicle-skid-marks', mesh: skid.mesh, stages: ['fragment'], singleRenderUbo: false },
        { name: 'vehicle-trails', mesh: trail.mesh, stages: ['fragment'], singleRenderUbo: false },
        { name: 'particle-dust', mesh: particles.mesh, stages: ['vertex'], singleRenderUbo: true },
      ]

      for (const c of cases) {
        for (const [lang, f16] of [['wgsl', true], ['wgsl', false], ['glsl', false]] as const) {
          const st = buildDetailed(c.mesh, lang, f16)
          expect(shaderScopeErrors(st.vertex, st.fragment, lang), `${c.name} (${lang} f16=${f16})`).toEqual([])

          if (lang === 'wgsl' && c.singleRenderUbo) {
            expect(st.renderBindings, `${c.name} render group`).toHaveLength(1)
            expect(st.renderBindings![0].visibility, `${c.name} all-stage visibility`).toBe(7)
          }
        }
      }
    } finally {
      skid.dispose()
      trail.dispose()
      particles.dispose()
      geo.dispose()
      fragMat.dispose()
      vertMat.dispose()
      surfOffMat.dispose()
      dualMat.dispose()
      floatMat.dispose()
      padMat.dispose()
      setWaterSplitBed(null)
      bed.texture.dispose()
    }
  })
})
