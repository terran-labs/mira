import { describe, expect, it } from 'vitest'
import { PerspectiveCamera, Scene, WebGPURenderer, WGSLNodeBuilder } from 'three/webgpu'
import { params } from '../../shared/params'
import { presetCell } from '../../src/core/quality'
import { AlienSkyMesh } from '../../src/world/sky/AlienSkyMesh'
import { skyViewLut } from '../../src/world/sky/skyParams'
import {
  SKY_VIEW_LUT_ABOVE_MIN_V,
  SKY_VIEW_LUT_BELOW_MAX_V,
  SKY_VIEW_LUT_HEIGHT,
  SKY_VIEW_LUT_WIDTH,
  decodeSkyViewUv,
  encodeSkyViewUv,
  skyViewHorizonParams,
} from '../../src/world/sky/skyViewLutMath'

describe('Sky-View LUT parameterization (Hillaire 2020)', () => {
  it('round-trips view directions across ground, horizon, sky, zenith, and orbit', () => {
    const regimes = [
      { name: 'sea-level', rc: 770.5, rg: 770 },
      { name: 'hilltop', rc: 860, rg: 770 },
      { name: 'high-jet', rc: 1200, rg: 770 },
      { name: 'orbit', rc: 1700, rg: 770 },
    ]
    for (const r of regimes) {
      const h = skyViewHorizonParams(r.rc, r.rg)
      expect(h.horizonElev).toBeLessThanOrEqual(0)
      expect(h.aboveSpan).toBeGreaterThan(0)
      expect(h.belowSpan).toBeGreaterThan(0)
      for (let i = 0; i < 40; i++) {
        const phi = -Math.PI + (i + 0.5) * (2 * Math.PI / 40)
        for (let j = 0; j < 20; j++) {
          const elev = -Math.PI * 0.49 + j * (Math.PI * 0.98 / 19)
          const dx = Math.cos(elev) * Math.cos(phi)
          const dy = Math.sin(elev)
          const dz = Math.cos(elev) * Math.sin(phi)
          const isGround = elev < h.horizonElev
          const [u, v] = encodeSkyViewUv(dx, dy, dz, isGround, h)
          expect(u).toBeGreaterThanOrEqual(0)
          expect(u).toBeLessThanOrEqual(1)
          // Strict zero-bleed separation across v = 0.5 boundary
          if (isGround) {
            expect(v).toBeLessThanOrEqual(SKY_VIEW_LUT_BELOW_MAX_V + 1e-12)
            expect(v).toBeGreaterThanOrEqual(0.5 / SKY_VIEW_LUT_HEIGHT - 1e-12)
          } else {
            expect(v).toBeGreaterThanOrEqual(SKY_VIEW_LUT_ABOVE_MIN_V - 1e-12)
            expect(v).toBeLessThanOrEqual(1 - 0.5 / SKY_VIEW_LUT_HEIGHT + 1e-12)
          }
          const decoded = decodeSkyViewUv(u, v, h)
          expect(decoded.isGround).toBe(isGround)
          const dot = dx * decoded.dir[0] + dy * decoded.dir[1] + dz * decoded.dir[2]
          expect(dot, `${r.name} phi=${phi} elev=${elev}`).toBeGreaterThan(0.9999)
        }
      }
    }
  })

  it('concentrates vertical texel resolution near the planet horizon', () => {
    const h = skyViewHorizonParams(770.5, 770)
    const row54 = decodeSkyViewUv(0.5, (54 + 0.5) / SKY_VIEW_LUT_HEIGHT, h)
    const row55 = decodeSkyViewUv(0.5, (55 + 0.5) / SKY_VIEW_LUT_HEIGHT, h)
    const row106 = decodeSkyViewUv(0.5, (106 + 0.5) / SKY_VIEW_LUT_HEIGHT, h)
    const row107 = decodeSkyViewUv(0.5, (107 + 0.5) / SKY_VIEW_LUT_HEIGHT, h)
    const dHorizon = Math.asin(row55.dir[1]) - Math.asin(row54.dir[1])
    const dZenith = Math.asin(row107.dir[1]) - Math.asin(row106.dir[1])
    expect(dHorizon).toBeLessThan(0.002) // < 0.12 deg at the horizon
    expect(dZenith / dHorizon).toBeGreaterThan(40)
  })
})

describe('Sky-View LUT quality presets and WGSL compile gating', () => {
  it('enables sky.viewLut by default on Mobile Minimal..High and leaves Cinematic/Ultra and Desktop off', () => {
    for (const lvl of [0, 1, 2, 3] as const) {
      expect(presetCell('sky.viewLut', lvl, 'mobile')).toBe(1)
      expect(presetCell('sky.viewLut', lvl, 'desktop')).toBe(0)
    }
    for (const lvl of [4, 5] as const) {
      expect(presetCell('sky.viewLut', lvl, 'mobile')).toBe(0)
      expect(presetCell('sky.viewLut', lvl, 'desktop')).toBe(0)
    }
  })

  it('compiles AlienSkyMesh without the per-pixel raymarch loop when sky.viewLut is enabled, and runs f16 march in SkyViewLut', () => {
    const prev = skyViewLut.value
    params.set('sky.viewLut', 1)
    const sky = new AlienSkyMesh()
    const renderer = new WebGPURenderer({ canvas: {} as HTMLCanvasElement })
    Object.assign(renderer, { _bindings: undefined })
    renderer.hasFeature = (f: string) => f === 'shader-f16'
    const buildFrag = (mesh: any) => {
      const builder = new WGSLNodeBuilder(mesh, renderer) as WGSLNodeBuilder & {
        scene: Scene; build(): void; fragmentShader: string
      }
      builder.scene = new Scene()
      builder.camera = new PerspectiveCamera()
      builder.build()
      return builder.fragmentShader
    }
    try {
      const skyWgsl = buildFrag(sky)
      expect(skyWgsl).not.toContain('atmoScatterStepF16')
      const lut = sky.getViewLut()
      expect(lut).not.toBeNull()
      expect(lut!.target.width).toBe(SKY_VIEW_LUT_WIDTH)
      expect(lut!.target.height).toBe(SKY_VIEW_LUT_HEIGHT)
      const lutWgsl = buildFrag((lut as any).quad)
      expect(lutWgsl).toContain('enable f16;')
      expect(lutWgsl).toContain('atmoScatterStepF16')
    } finally {
      sky.geometry.dispose()
      ;(sky.material as any).dispose()
      params.set('sky.viewLut', prev)
    }
  })
})
