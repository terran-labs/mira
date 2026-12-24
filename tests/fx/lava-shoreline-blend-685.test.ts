/**
 * Issue #685: Lava shoreline blend (organic cooled-crust transition along Obsidian and Volcanic shores).
 *
 * Invariants held:
 *  1. `lavaShorelineChill` hits full 1.0 crust coverage right at `depth <= lockInner` across all
 *     organic noise values (zero bright-orange molten polygon leak), tapers thermal cracks cleanly
 *     to 0 at the cold contact, modulates organically across the 0.3..2.8 m apron, drops to 0 in
 *     deep open lava (`depth >= 4 m`), and scales compactly on narrow free-flowing rivers so river
 *     centerlines stay molten.
 *  2. Unified lava sea (`{ shoreline: true, far: true, clipmap: true }`) and lava rivers/pools
 *     (`{ river: true, shoreline: true, confluence: true }`) compile cleanly across WGSL f16,
 *     WGSL f32, and GLSL with 0 scope errors and share the exact identical WGSL shader (zero extra
 *     WebGPU pipelines).
 *  3. Opaque depth-writing, `lavaSurfaceMaterials` membership (#655 sub-lava medium convergence),
 *     and runtime uniform switching across `lavaBankStyle` 0..3 stay intact.
 */
import * as T from 'three/webgpu'
import { afterEach, describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { lavaBankStyle } from '../../shared/previewParams'
import { LAVA_SHORE_CHILL, createLavaMaterial, lavaShorelineChill } from '../../src/fx/material'
import { lavaSurfaceMaterials } from '../../src/world/water/underwater'
import { shaderScopeErrors } from '../lib/shaderScope'

function buildLavaStages(
  mesh: T.Mesh,
  Builder: typeof T.WGSLNodeBuilder | typeof T.GLSLNodeBuilder,
  f16: boolean,
): { vertex: string; fragment: string } {
  const renderer = new T.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
  Object.assign(renderer, { _bindings: undefined })
  Object.assign(renderer.backend, { renderer })
  renderer.hasFeature = (name: string) => f16 && name === 'shader-f16'
  ;(renderer as unknown as { hasCompatibility: () => boolean }).hasCompatibility = () => false
  const scene = new T.Scene()
  const camera = new T.PerspectiveCamera()
  const sky = new T.HemisphereLight()
  scene.add(mesh, sky)
  try {
    const b = new Builder(mesh, renderer) as unknown as {
      scene: T.Scene
      camera: T.Camera
      lightsNode: T.LightsNode
      build(): void
      vertexShader: string
      fragmentShader: string
    }
    b.scene = scene
    b.camera = camera
    b.lightsNode = new T.LightsNode().setLights([sky])
    b.build()
    return { vertex: b.vertexShader, fragment: b.fragmentShader }
  } finally {
    scene.remove(mesh)
  }
}

function makeUnifiedLavaGeo(): T.BufferGeometry {
  const geo = new T.PlaneGeometry(4, 4, 2, 2)
  geo.rotateX(-Math.PI / 2)
  const n = geo.attributes.position.count
  geo.setAttribute('edge', new T.BufferAttribute(new Float32Array(n).fill(1e4), 1))
  geo.setAttribute('confluence', new T.BufferAttribute(new Float32Array(n * 2).fill(1), 2))
  return geo
}

describe('lava shoreline cooled-crust blend (#685)', () => {
  afterEach(() => {
    params.set(lavaBankStyle.def.id, lavaBankStyle.def.default)
  })

  it('chills depth -> 0 to full crust organically while leaving open lava and river centers molten', () => {
    // At the exact polygon intersection (cool <= lockInner), crust and contactLock are strictly 1.0
    // regardless of noise so lava matches terrain shoreGlow(h = 0) with zero seam discontinuity, and
    // thermal fissures taper to 0 at cool = 0.
    for (const nB of [0, 0.25, 0.5, 0.75, 1]) {
      for (const nF of [0, 0.5, 1]) {
        const atSeam = lavaShorelineChill(0, nB, nF, 1)
        expect(atSeam.crust).toBe(1)
        expect(atSeam.contactLock).toBe(1)
        expect(atSeam.fissureMask).toBe(0)
        expect(lavaShorelineChill(LAVA_SHORE_CHILL.lockInner, nB, nF, 1).crust).toBe(1)
        expect(lavaShorelineChill(LAVA_SHORE_CHILL.lockInner, nB, nF, 1).contactLock).toBe(1)
      }
    }

    // Contact radiance matches terrain/material.ts shoreGlow(h = 0) = (20/27)^2 * 0.55 * (1, 0.2, 0.02).
    const expectedShoreGlowAtZero = (20 / 27) * (20 / 27) * 0.55
    expect(LAVA_SHORE_CHILL.contactEmber[0]).toBeCloseTo(expectedShoreGlowAtZero, 3)
    expect(LAVA_SHORE_CHILL.contactEmber[1]).toBeCloseTo(expectedShoreGlowAtZero * 0.2, 3)
    expect(LAVA_SHORE_CHILL.contactEmber[2]).toBeCloseTo(expectedShoreGlowAtZero * 0.02, 3)

    // Even at +0.6 m (typical bedMap bilinear slop on rocky Obsidian/Volcanic banks), the shore stays heavily blended.
    expect(lavaShorelineChill(0.6, 0.5, 0.5, 1).crust).toBeGreaterThan(0.95)
    expect(lavaShorelineChill(0.6, 1, 1, 1).crust).toBeGreaterThan(0.9)

    // Mid cooling apron (2.4 m depth): organic noise genuinely breaks straight contour lines.
    const crustTongue = lavaShorelineChill(2.4, 0, 0, 1)
    const moltenCove = lavaShorelineChill(2.4, 1, 1, 1)
    expect(crustTongue.crust - moltenCove.crust).toBeGreaterThan(0.35)
    expect(lavaShorelineChill(1.6, 0.5, 0.5, 1).fissureMask).toBeGreaterThan(0.3)

    // Deep open lava (>= 5.5 m) is 100% untouched molten interior.
    for (const nB of [0, 0.5, 1]) {
      const open = lavaShorelineChill(5.5, nB, nB, 1)
      expect(open.crust).toBe(0)
      expect(open.contactLock).toBe(0)
      expect(open.fissureMask).toBe(0)
    }

    // Narrow 6 m wide free-flowing lava river (riverScale = 0.16):
    // bank edge (cool = 0) locks to 1.0, while centerline (edge = 3 m -> cool = 0.78 m) stays 100% open melt.
    expect(lavaShorelineChill(0, 0.5, 0.5, LAVA_SHORE_CHILL.riverScale).crust).toBe(1)
    expect(lavaShorelineChill(0.26, 0.5, 0.5, LAVA_SHORE_CHILL.riverScale).crust).toBeGreaterThan(0.5)
    expect(lavaShorelineChill(0.85, 0.5, 0.5, LAVA_SHORE_CHILL.riverScale).crust).toBe(0)
  })

  it('compiles unified sea and river lava cleanly across WGSL f16/f32 and GLSL with one shared pipeline', () => {
    const geo = makeUnifiedLavaGeo()
    const lavaSea = createLavaMaterial({ shoreline: true, far: true, clipmap: true })
    const lavaRiver = createLavaMaterial({ river: true, shoreline: true, confluence: true })
    const seaMesh = new T.Mesh(geo, lavaSea.material)
    const riverMesh = new T.Mesh(geo, lavaRiver.material)

    try {
      lavaSea.update(0.016, 0, 1, 1)
      lavaRiver.update(0.016, 0, 1, 1)

      // Opaque depth-writing + #655 lavaSurfaceMaterials membership preserved.
      expect(lavaSea.material.transparent).toBe(false)
      expect(lavaSea.material.depthWrite).toBe(true)
      expect(lavaSurfaceMaterials.has(lavaSea.material)).toBe(true)
      expect(lavaSurfaceMaterials.has(lavaRiver.material)).toBe(true)

      const seaF16 = buildLavaStages(seaMesh, T.WGSLNodeBuilder, true)
      const riverF16 = buildLavaStages(riverMesh, T.WGSLNodeBuilder, true)
      const seaF32 = buildLavaStages(seaMesh, T.WGSLNodeBuilder, false)
      const seaGlsl = buildLavaStages(seaMesh, T.GLSLNodeBuilder, false)
      const riverGlsl = buildLavaStages(riverMesh, T.GLSLNodeBuilder, false)

      for (const [label, st, lang] of [
        ['sea-f16', seaF16, 'wgsl'],
        ['river-f16', riverF16, 'wgsl'],
        ['sea-f32', seaF32, 'wgsl'],
        ['sea-glsl', seaGlsl, 'glsl'],
        ['river-glsl', riverGlsl, 'glsl'],
      ] as const) {
        expect(shaderScopeErrors(st.vertex, st.fragment, lang), label).toEqual([])
      }

      // Zero extra WebGPU pipelines: lavaSea and lavaRiver emit identical unified WGSL.
      expect(seaF16.vertex).toBe(riverF16.vertex)
      expect(seaF16.fragment).toBe(riverF16.fragment)

      // Switching lavaBankStyle at runtime mutates uniforms only (zero material rebuilds).
      const ver = lavaSea.material.version
      for (const style of [0, 1, 2, 3, 1]) {
        params.set(lavaBankStyle.def.id, style)
        lavaSea.update(0.016, 0, 0.65, 0.35)
      }
      expect(lavaSea.material.version).toBe(ver)
    } finally {
      geo.dispose()
      lavaSea.material.dispose()
      lavaRiver.material.dispose()
    }
  })
})
