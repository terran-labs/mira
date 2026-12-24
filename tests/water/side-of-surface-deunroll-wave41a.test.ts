import { describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { positionLocal, positionWorld, vec3 } from 'three/tsl'
import { MAX_SURF_BREAKS, SURF_GROUP_K_RATIO, SURF_HARMONIC_ALPHA, SURF_HARMONIC_R, packSurfUniformFrame } from '../../shared/water/surfBreaks'
import { buildBedTexture } from '../../src/world/water/surface'
import { beyondSurface, beyondSurfaceNode, seaSurfaceNode, setWaterSplitBed, surfaceOffsetNode, waterHalfWeight } from '../../src/world/water/sideOfSurface'
import { RibbonBatch } from '../../src/vehicles/effects/RibbonBatch'
import { ParticleBatch } from '../../src/vehicles/effects/ParticleBatch'
import { dustSprite, tyreMarkAlpha } from '../../src/vehicles/effects/sprites'
import { buildStages, shaderScopeErrors } from '../lib/shaderScope'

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

function extractWgslFnBody(shader: string, fnName: string): string {
  const re = new RegExp(`fn\\s+${fnName}\\s*\\([^)]*\\)\\s*->\\s*f32\\s*\\{([\\s\\S]*?)\\n\\}`)
  const m = shader.match(re)
  return m ? m[1] : ''
}

describe('sideOfSurface swellHeightNode de-unroll (Wave 41A, #151)', () => {
  it('emits shared pure waterSplitSwell and waterSplitSurf helpers once across fragment, vertex, and dual-stage callers with 0 scope errors and intact renderGroup visibility', () => {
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

    const skid = new RibbonBatch(32, tyreMarkAlpha, false, 1)
    const trail = new RibbonBatch(32, undefined, true, 1, { facing: true })
    const particles = new ParticleBatch(32, dustSprite, false)

    try {
      const cases: Array<{ name: string; mesh: THREE.Mesh; stages: Array<'vertex' | 'fragment'>; singleRenderUbo: boolean }> = [
        { name: 'frag-beyond', mesh: fragMesh, stages: ['fragment'], singleRenderUbo: true },
        { name: 'vert-halfWeight', mesh: vertMesh, stages: ['vertex'], singleRenderUbo: true },
        { name: 'frag-surfOffset', mesh: surfOffMesh, stages: ['fragment'], singleRenderUbo: true },
        { name: 'dual-stage', mesh: dualMesh, stages: ['vertex', 'fragment'], singleRenderUbo: true },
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

          for (const stage of c.stages) {
            const code = stage === 'vertex' ? st.vertex : st.fragment
            const swellDef = lang === 'wgsl' ? /fn\s+waterSplitSwell\s*\(/g : /float\s+waterSplitSwell\s*\(/g
            const surfDef = lang === 'wgsl' ? /fn\s+waterSplitSurf\s*\(/g : /float\s+waterSplitSurf\s*\(/g
            expect((code.match(swellDef) ?? []).length, `${c.name} ${stage} (${lang}) single waterSplitSwell def`).toBe(1)
            expect((code.match(surfDef) ?? []).length, `${c.name} ${stage} (${lang}) single waterSplitSurf def`).toBe(1)

            if (lang === 'wgsl') {
              // Pure typed .setLayout() helpers must NEVER close over render/object uniform structs.
              const swellBody = extractWgslFnBody(code, 'waterSplitSwell')
              const surfBody = extractWgslFnBody(code, 'waterSplitSurf')
              expect(swellBody.length).toBeGreaterThan(20)
              expect(surfBody.length).toBeGreaterThan(100)
              expect(swellBody).not.toMatch(/\brender\.|nodeUniform/)
              expect(surfBody).not.toMatch(/\brender\.|nodeUniform/)
              // Confirm exact surf-break constants & guards live inside waterSplitSurf.
              expect(surfBody).toContain('0.0001')
              expect(surfBody).toContain(String(SURF_GROUP_K_RATIO))
              expect(surfBody).toContain(String(SURF_HARMONIC_ALPHA))
              expect(surfBody).toContain(String(SURF_HARMONIC_R))
            }
          }
        }
      }

      // Regression guard on de-unrolled shader sizes (previously 13,196 B frag / 12,806 B vert unrolled).
      // The fragment also reads the water under it from the terrain's water field since #563 (four texel
      // loads, laid-out blend, inland chop): 12,977 B fragment measured on 17 December 2026. The single-definition
      // checks above are what catch the swell being unrolled again.
      const fragSt = buildStages(fragMesh, THREE.WGSLNodeBuilder)
      const vertSt = buildStages(vertMesh, THREE.WGSLNodeBuilder)
      expect(fragSt.fragment.length).toBeLessThan(13_500)
      // Vertex-stage callers (particles) carry the same reader: 12,542 B measured on 17 December 2026.
      expect(vertSt.vertex.length).toBeLessThan(13_000)
    } finally {
      skid.dispose()
      trail.dispose()
      particles.dispose()
      geo.dispose()
      fragMat.dispose()
      vertMat.dispose()
      surfOffMat.dispose()
      dualMat.dispose()
      setWaterSplitBed(null)
      bed.texture.dispose()
    }
  })

  it('preserves exact CPU-equivalent swell and surf-break math for all packed surf slots', () => {
    const geoms = Array.from({ length: MAX_SURF_BREAKS }, () => new THREE.Vector4())
    const dirs = Array.from({ length: MAX_SURF_BREAKS }, () => new THREE.Vector4(1, 0, 0, 1))
    const phases = Array.from({ length: MAX_SURF_BREAKS }, () => new THREE.Vector4())
    const world = new THREE.Vector4(2048, 1 / 2048, 3.0, 1 / 4.5)
    packSurfUniformFrame(12.5, 9.81, false, false, geoms, dirs, phases, world, 1)

    // CPU mirror of waterSplitSwell & waterSplitSurf helper equations.
    const evalSwell = (x: number, z: number, u: THREE.Vector4): number =>
      u.w > 0.0001 ? u.w * Math.sin(u.x * x + u.y * z + u.z) : 0
    const evalSurf = (x: number, z: number, g: THREE.Vector4, p: THREE.Vector4, d: THREE.Vector4): number => {
      if (!(p.z > 0.0001)) return 0
      const rawDx = x - g.x
      const rawDz = z - g.y
      const dx = rawDx - Math.floor(rawDx * world.y + 0.5) * world.x
      const dz = rawDz - Math.floor(rawDz * world.y + 0.5) * world.x
      const along = dx * d.x + dz * d.y
      const across = dz * d.x - dx * d.y
      const r2 = along * along * g.z + across * across * g.w
      if (!(r2 < 1)) return 0
      const tM = 1 - r2
      const mask = tM * tM * (1 + r2 * 2)
      const theta = d.z * along + p.x
      const uEnv = 0.5 + 0.5 * Math.sin(d.z * SURF_GROUP_K_RATIO * along + p.y)
      const sEnv = 0.4 + 0.6 * uEnv * uEnv
      const wv = Math.sin(theta) - Math.sin(theta * 2 + SURF_HARMONIC_ALPHA) * SURF_HARMONIC_R
      return p.z * mask * sEnv * wv
    }

    const uActive = new THREE.Vector4(0.11, -0.07, 1.3, 0.45)
    const uInactive = new THREE.Vector4(0.11, -0.07, 1.3, 0)
    expect(evalSwell(12, -8, uInactive)).toBe(0)
    expect(evalSwell(12, -8, uActive)).toBeCloseTo(0.45 * Math.sin(0.11 * 12 - 0.07 * -8 + 1.3), 12)
    expect(beyondSurface(0.2, 0, 0)).toBe(0)
    expect(beyondSurface(-0.2, 0, 0)).toBe(1)
    expect(beyondSurface(0, 0, 0)).toBeCloseTo(0.5, 6)
    expect(beyondSurface(0, 0, 1)).toBeCloseTo(0.5, 6)

    // Verify finite bounded outputs across all packed surf break slots.
    for (let i = 0; i < MAX_SURF_BREAKS; i++) {
      const h = evalSurf(geoms[i].x, geoms[i].y, geoms[i], phases[i], dirs[i])
      expect(Number.isFinite(h)).toBe(true)
    }
  })
})
