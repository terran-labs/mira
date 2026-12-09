/**
 * The physical sun (issue 470, src/world/sky/sunOptics.ts), what must stay true: no shafts, halo
 * or corona in air where there is no air; every number finite for any input; nothing steps as the
 * sun rises or the weather turns; the halo sits at 22 degrees; production keeps its sun.
 */
import { describe, expect, it } from 'vitest'
import { GLSLNodeBuilder, Mesh, MeshBasicNodeMaterial, PerspectiveCamera, Scene, SphereGeometry, Vector3, WebGPURenderer, WGSLNodeBuilder } from 'three/webgpu'
import { dot, uniform } from 'three/tsl'
import { iceHaloSky } from '../../src/world/sky/sunOpticsNodes'
import { applyChannelDefaults } from '../../shared/params'
import { skySunLook } from '../../shared/previewParams'
import {
  HALO_RADIUS, SUN_LOOK_PHYSICAL, type SunAirInput, type SunOptics, freezingAir, haloRing, sundogAzimuth, sunOptics,
} from '../../src/world/sky/sunOptics'

const DEG = Math.PI / 180
const base = (over: Partial<SunAirInput> = {}): SunAirInput => ({
  air: 1, rayleigh: 1, turbidity: 4, mieCoefficient: 0.01, mieG: 0.8, blueSunset: 0, fogDensity: 0.0003,
  cloudCoverage: 0.4, sunY: 0.2, ice: 0.6, tint: [1.2, 0.9, 0.6], ...over,
})
const numbers = (o: SunOptics) => [o.air, o.coronaWidth, o.corona, o.lobe, o.warmth, ...o.tint, o.shafts, o.halo, o.parhelic, o.sundogs, o.sundogAngle]

describe('physical sun: air', () => {
  it('has no shafts, no halo and no corona in air where there is none', () => {
    for (const sunY of [-0.2, 0, 0.05, 0.3, 0.7, 1]) for (const ice of [0, 1]) for (const fog of [0, 0.005]) {
      const o = sunOptics(base({ air: 0, sunY, ice, fogDensity: fog, turbidity: 20, mieCoefficient: 0.1 }))
      expect(o.shafts).toBe(0)
      expect(o.halo).toBe(0)
      expect(o.parhelic).toBe(0)
      expect(o.sundogs).toBe(0)
      expect(o.corona).toBe(0)
      expect(o.lobe).toBe(0)
    }
  })
  it('has no halo without ice', () => {
    for (const sunY of [0, 0.2, 0.6]) expect(sunOptics(base({ ice: 0, sunY })).halo).toBe(0)
  })
  it('stays finite and in range for any input', () => {
    const bad = [Number.NaN, -Infinity, Infinity, -5, 0, 0.5, 1, 1e9]
    for (const v of bad) {
      const o = sunOptics({ air: v, rayleigh: v, turbidity: v, mieCoefficient: v, mieG: v, blueSunset: v, fogDensity: v, cloudCoverage: v, sunY: v, ice: v, tint: [v, v, v] })
      for (const n of numbers(o)) {
        expect(Number.isFinite(n), `input ${v}`).toBe(true)
        expect(n).toBeGreaterThanOrEqual(0)
      }
      expect(o.coronaWidth).toBeGreaterThan(0)
    }
  })
  it('changes smoothly across a sunrise: no step anywhere', () => {
    let last = numbers(sunOptics(base({ sunY: -0.3 })))
    for (let i = 1; i <= 1300; i++) {
      const now = numbers(sunOptics(base({ sunY: -0.3 + i * 0.001 })))
      now.forEach((n, k) => expect(Math.abs(n - last[k]), `output ${k} at sunY ${-0.3 + i * 0.001}`).toBeLessThan(0.02))
      last = now
    }
  })
  it('changes smoothly across a weather sweep: fog, cloud, dust, ice and air', () => {
    const sweeps: [keyof SunAirInput, number, number][] = [
      ['fogDensity', 0, 0.005], ['cloudCoverage', 0, 1], ['turbidity', 0, 20], ['mieCoefficient', 0, 0.1], ['mieG', 0, 0.999],
      ['ice', 0, 1], ['air', 0, 1], ['blueSunset', 0, 1], ['rayleigh', 0, 4],
    ]
    for (const [key, from, to] of sweeps) {
      let last = numbers(sunOptics(base({ [key]: from })))
      for (let i = 1; i <= 1000; i++) {
        const now = numbers(sunOptics(base({ [key]: from + (to - from) * i / 1000 })))
        now.forEach((n, k) => expect(Math.abs(n - last[k]), `${key} output ${k} step ${i}`).toBeLessThan(0.03))
        last = now
      }
    }
  })
  it('gives misty or dusty air richer light than clear air', () => {
    const clear = sunOptics(base({ turbidity: 2, mieCoefficient: 0.005, fogDensity: 0.00015, cloudCoverage: 0 }))
    const misty = sunOptics(base({ turbidity: 2, mieCoefficient: 0.005, fogDensity: 0.0008, cloudCoverage: 0 }))
    const dusty = sunOptics(base({ turbidity: 7, mieCoefficient: 0.014, fogDensity: 0.00015, cloudCoverage: 0 }))
    expect(misty.shafts).toBeGreaterThan(clear.shafts)
    expect(dusty.coronaWidth).toBeGreaterThan(clear.coronaWidth)
    expect(dusty.corona).toBeGreaterThan(clear.corona)
  })
  it('keeps the world\'s own low-sun colour: an ice-blue glow is not warmed', () => {
    const o = sunOptics(base({ sunY: 0.02, tint: [0.7, 0.95, 1.3], blueSunset: 1 }))
    expect(o.tint[2]).toBeGreaterThan(o.tint[0])
  })
})

describe('physical sun: ice', () => {
  it('rings the sun at 22 degrees, red inside and blue outside, dark within', () => {
    for (const channel of [0, 1, 2] as const) {
      let peak = 0, at = 0
      for (let a = 15 * DEG; a < 32 * DEG; a += 0.01 * DEG) {
        const r = haloRing(a, channel)
        if (r > peak) { peak = r; at = a }
      }
      expect(at / DEG).toBeGreaterThan(21.3)
      expect(at / DEG).toBeLessThan(23)
      expect(haloRing(20 * DEG, channel)).toBe(0)
    }
    // Red rises first: inside the ring it is red that shows.
    const inside = HALO_RADIUS - 0.4 * DEG
    expect(haloRing(inside, 0)).toBeGreaterThan(haloRing(inside, 2))
  })
  it('puts the sundogs at 22 degrees with the sun on the horizon and further out as it climbs', () => {
    expect(sundogAzimuth(0) / DEG).toBeGreaterThan(21.5)
    expect(sundogAzimuth(0) / DEG).toBeLessThan(22.5)
    let last = sundogAzimuth(0)
    for (let y = 0.05; y <= 0.75; y += 0.05) {
      const now = sundogAzimuth(y)
      expect(now).toBeGreaterThan(last)
      last = now
    }
    expect(sunOptics(base({ sunY: 0.9 })).sundogs).toBe(0)
  })
  it('finds freezing air above the snow line and none on a world without snow', () => {
    expect(freezingAir(2, 0)).toBe(0)
    expect(freezingAir(2, 1)).toBe(0)
    expect(freezingAir(0.03, 0)).toBeGreaterThan(0.5)
    expect(freezingAir(0.36, 0.5)).toBeGreaterThan(freezingAir(0.36, 0))
    for (const bad of [Number.NaN, Infinity, -Infinity]) expect(Number.isFinite(freezingAir(bad, bad))).toBe(true)
  })
})

describe('physical sun: shipping', () => {
  it('defaults to the physical sun in both production and beta', () => {
    expect(skySunLook.def.default).toBe(SUN_LOOK_PHYSICAL)
    try {
      applyChannelDefaults('beta')
      expect(skySunLook.value).toBe(SUN_LOOK_PHYSICAL)
    } finally {
      applyChannelDefaults('production')
    }
    expect(skySunLook.value).toBe(SUN_LOOK_PHYSICAL)
  })
})

describe('physical sun: the shader', () => {
  // A halo that fails to build on one backend would take the whole sky with it on that backend.
  it.each([['WGSL', WGSLNodeBuilder], ['GLSL', GLSLNodeBuilder]] as const)('builds the ice optics in %s', (_, Builder) => {
    const renderer = new WebGPURenderer({ canvas: {} as HTMLCanvasElement })
    Object.assign(renderer, { _bindings: undefined })
    renderer.hasFeature = () => false
    const material = new MeshBasicNodeMaterial(), geometry = new SphereGeometry()
    try {
      const ray = uniform(new Vector3(0.3, 0.2, 0.93).normalize()), sun = uniform(new Vector3(0, 0.2, 0.98).normalize())
      material.colorNode = iceHaloSky(ray, sun, dot(ray, sun), uniform(1), uniform(0.7), uniform(0.5), uniform(0.38))
      const builder = new Builder(new Mesh(geometry, material), renderer) as unknown as {
        camera: PerspectiveCamera; scene: Scene; build(): void; fragmentShader: string
      }
      builder.camera = new PerspectiveCamera()
      builder.scene = new Scene()
      builder.build()
      expect(builder.fragmentShader).toMatch(/\bacos\s*\(/)
    } finally { material.dispose(); geometry.dispose() }
  })
})
