/**
 * The reworked sun shafts (issue 360), what must stay true: production ships the graph it
 * shipped, a beam never reaches white or goes dark or non-finite whatever a slider or a broken
 * input gives it, a cloud's edge makes no hard edge in a beam, there are none without air,
 * no streak pattern shapes the beams (issue 470), and choosing a look builds nothing.
 */
import { describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { applyChannelDefaults, type Param, type ParamValue } from '../../shared/params'
import { PostChain, type PostGraphPreset } from '../../src/fx/post/PostChain'
import * as P from '../../src/fx/post/params'
import {
  GOD_RAY_LOOKS, GOD_RAY_PASSES, LENGTH_DEFAULT, LENGTH_MAX, type GodRayStyle, type GodRayTuning,
  cloudTransmittance, forwardLobe, godRayAddCpu, godRayCascade, godRayEmitterCpu, godRayFrame, godRayLight, godRayStyle, godRayTaps, shaftAir, shoulder,
} from '../../src/fx/post/godRays'
import { shaftTaps } from '../../src/fx/post/gate'
import { SILK_MEAN, silkPatternCpu, sunburstPatternCpu } from '../../src/fx/post/sunburst'

const styles: GodRayStyle[] = [1, 2, 3]
const tuning = (over: Partial<GodRayTuning> = {}): GodRayTuning => ({
  amount: P.postShafts.def.default, air: 1, beams: 1, corona: 1, warmth: 1, shade: 1, ceiling: 1, length: LENGTH_DEFAULT, ...over,
})
const sunHeights = [-0.2, 0, 0.05, 0.3, 0.7, 1]

describe('reworked sun shafts: shipping', () => {
  it('ships off in production and on in beta', () => {
    expect(P.postShaftRework.def.default).toBe(0)
    expect(P.postShaftRework.value).toBe(0)
    try {
      applyChannelDefaults('beta')
      expect(P.postShaftRework.value).toBe(1)
    } finally {
      applyChannelDefaults('production')
    }
    expect(P.postShaftRework.value).toBe(0)
  })
  it('builds its own post graph only with the switch on, and none for a change of look', () => {
    const draw = vi.spyOn(THREE.RenderPipeline.prototype, 'render').mockImplementation(() => {})
    const patched = [
      [P.postOn, true], [P.postBloom, 0], [P.postShafts, 0.55], [P.postFlare, 0.5], [P.postAO, 0], [P.postGI, 0],
      [P.postContact, 0], [P.postClouds, 0], [P.postDebug, 0], [P.postMotionBlur, 0], [P.postHeat, 0], [P.postTemporal, false],
      [P.postShaftRework, 0], [P.postShaftStyle, 1],
    ] as const
    const original = patched.map(([param]) => param.value)
    const renderer = {
      toneMapping: THREE.ACESFilmicToneMapping, outputColorSpace: THREE.SRGBColorSpace, toneMappingExposure: 1,
      shadowMap: { enabled: true }, getDrawingBufferSize: (size: THREE.Vector2) => size.set(800, 450),
    } as unknown as THREE.WebGPURenderer
    const chain = new PostChain({ quality: { postTier: 'full', getQualityState: () => ({ level: 4 }) } }, { sunDirection: new THREE.Vector3(0, 1, -1).normalize() })
    const preset = (values: Record<string, number>): PostGraphPreset => ({ level: 4, tier: 'full', value: id => values[id] })
    const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
    try {
      for (const [param, value] of patched) (param as Param<ParamValue>).value = value
      chain.render(renderer, scene, camera)
      const off = chain.coveredVariantKey(preset({ 'post.shaftRework': 0 }))
      // The shipped graph's key carries no trace of the preview.
      expect(off).toBe(chain.coveredVariantKey(preset({})))
      expect(chain.coveredVariantKey(preset({ 'post.shaftRework': 1 }))).not.toBe(off)
      // With no sun effects at all the switch changes nothing.
      const none = { 'post.shafts': 0, 'post.flare': 0, 'post.sunGlare': 0 }
      expect(chain.coveredVariantKey(preset({ ...none, 'post.shaftRework': 1 }))).toBe(chain.coveredVariantKey(preset({ ...none, 'post.shaftRework': 0 })))
      // The reworked graph builds, once, and every look and slider after that reuses it.
      const builds = chain.builds
      ;(P.postShaftRework as Param<number>).value = 1
      chain.render(renderer, scene, camera)
      expect(chain.builds).toBe(builds + 1)
      for (const style of styles) {
        ;(P.postShaftStyle as Param<number>).value = style
        for (const slider of [P.postShaftBeams, P.postShaftCorona, P.postShaftWarmth, P.postShaftShade, P.postShaftCeiling]) {
          ;(slider as Param<number>).value = slider.def.max!
          chain.render(renderer, scene, camera)
          ;(slider as Param<number>).value = slider.def.default
        }
      }
      expect(chain.builds).toBe(builds + 1)
    } finally {
      chain.dispose()
      draw.mockRestore()
      patched.forEach(([param], i) => { (param as Param<ParamValue>).value = original[i] })
    }
  })
  it('spends fewer taps than the shipped march, and the cascade stands for many more', () => {
    for (const tier of ['lite', 'full'] as const) {
      expect(godRayTaps(tier) * GOD_RAY_PASSES).toBeLessThanOrEqual(shaftTaps(tier))
      expect(godRayTaps(tier) ** GOD_RAY_PASSES).toBeGreaterThanOrEqual(64)
    }
    expect(godRayTaps('base')).toBe(0)
    expect(godRayTaps('off')).toBe(0)
  })
})

describe('reworked sun shafts: the light', () => {
  it('never adds more than the ceiling, however bright the source, and never takes light away', () => {
    for (const style of styles) for (const sunY of sunHeights) {
      const sliders = [P.postShaftBeams, P.postShaftCorona, P.postShaftCeiling]
      for (const pick of ['min', 'default', 'max'] as const) {
        const [beams, corona, ceiling] = sliders.map(s => s.def[pick]!)
        const frame = godRayFrame(style, sunY, tuning({ amount: P.postShafts.def.max!, beams, corona, ceiling }))
        // Whatever is behind the beam: night sky, blue sky, a white cloud or the sun's own disc.
        for (const pixel of [0, 0.2, 3, 6e4]) for (const blurred of [0, 1e-6, 0.01, 0.5, 4, 1e6, Infinity]) {
          const add = godRayAddCpu(Math.min(blurred, 1e30), 1, frame, pixel)
          expect(Number.isFinite(add), `style ${style} blurred ${blurred} pixel ${pixel}`).toBe(true)
          expect(add).toBeGreaterThanOrEqual(0)
          expect(add).toBeLessThanOrEqual(frame.cap + 1e-9)
        }
      }
    }
  })
  it('keeps every number of a look finite and in range for any setting', () => {
    const bad = [Number.NaN, -Infinity, Infinity, -5, 0, 1, 1e9]
    for (const style of styles) for (const sunY of [...sunHeights, Number.NaN]) for (const v of bad) {
      const frame = godRayFrame(style, sunY, { amount: v, air: v, beams: v, corona: v, warmth: v, shade: v, ceiling: v, length: v, physical: { shafts: v, coronaWidth: v, tint: [v, v, v] } })
      // Infinite strength is only ever asked for by a broken input; the shoulder still bounds what it adds.
      for (const n of [...frame.tint, ...frame.core, ...frame.wide, ...frame.mie, frame.warm, frame.lift, frame.shade, frame.cap, frame.cloudPower, frame.length, frame.falloff]) {
        expect(Number.isFinite(n), `style ${style} input ${v}`).toBe(true)
        expect(n).toBeGreaterThanOrEqual(0)
      }
      expect(Number.isNaN(frame.strength)).toBe(false)
      expect(frame.strength).toBeGreaterThanOrEqual(0)
      expect(frame.warm).toBeLessThanOrEqual(1)
      expect(frame.shade).toBeLessThanOrEqual(1)
      expect(frame.length).toBeLessThanOrEqual(LENGTH_MAX)
      expect(frame.cap).toBeGreaterThan(0)
    }
  })
  it('draws nothing without air: in space and on an airless world', () => {
    for (const style of styles) for (const sunY of sunHeights) {
      const frame = godRayFrame(style, sunY, tuning({ air: 0 }))
      expect(frame.strength).toBe(0)
      expect(frame.shade).toBe(0)
      expect(godRayAddCpu(100, 1, frame)).toBe(0)
    }
  })
  it('draws no beams where the physical sun finds no air to light', () => {
    for (const style of styles) for (const sunY of sunHeights) {
      const frame = godRayFrame(style, sunY, tuning({ physical: { shafts: 0, coronaWidth: 1, tint: [1, 1, 1] } }))
      expect(frame.strength).toBe(0)
      expect(godRayAddCpu(100, 1, frame)).toBe(0)
    }
  })
  it('takes the air\'s colour with the physical sun: an ice-blue glow stays blue', () => {
    const blue = godRayFrame(1, 0.05, tuning({ physical: { shafts: 1, coronaWidth: 1, tint: [0.7, 0.95, 1.3] } }))
    expect(blue.tint[2]).toBeGreaterThan(blue.tint[0])
  })
  it('keeps its strength wherever there is still a sky and fades smoothly to nothing in space', () => {
    expect(shaftAir(1)).toBe(1)
    // The owner's screenshot was taken at 126 m, where a quarter of the ground's air is left.
    expect(shaftAir(0.25)).toBe(1)
    expect(shaftAir(0)).toBe(0)
    for (const bad of [Number.NaN, -1, -Infinity]) expect(shaftAir(bad)).toBe(0)
    expect(shaftAir(Infinity)).toBe(0)
    let last = 0
    for (let i = 0; i <= 100; i++) {
      const share = shaftAir(i / 100)
      expect(share).toBeGreaterThanOrEqual(last)
      expect(share - last).toBeLessThan(0.1)
      last = share
    }
  })
  it('is warmer and stronger at golden hour than at mid-day, in every look', () => {
    for (const style of styles) {
      const noon = godRayFrame(style, 0.9, tuning()), dusk = godRayFrame(style, 0.05, tuning())
      expect(dusk.strength).toBeGreaterThan(noon.strength)
      // Warmer: less blue against red.
      expect(dusk.tint[2] / dusk.tint[0]).toBeLessThan(noon.tint[2] / noon.tint[0])
      expect(dusk.warm).toBeGreaterThanOrEqual(noon.warm)
    }
  })
  it('shapes beams by occlusion alone: no streak pattern multiplies them (issue 470)', () => {
    // The hairline spiderweb the owner saw came from a streak pattern on the beams. Neither the
    // look, the frame nor the composite carries one now: the composite's inputs are the colour,
    // the blurred light, the share, the angle to the sun and the exposure.
    for (const style of styles) expect('streak' in GOD_RAY_LOOKS[style]).toBe(false)
    expect('streak' in godRayFrame(1, 0.3, tuning())).toBe(false)
    expect(godRayLight.length).toBe(7)
  })
  it('shows a beam on a bright sky as on a dark one: it lifts what is behind it', () => {
    for (const style of styles) for (const sunY of [0.05, 0.9]) {
      const frame = godRayFrame(style, sunY, tuning())
      expect(frame.lift).toBeGreaterThan(0)
      expect(godRayAddCpu(0.3, 1, frame, 2.5)).toBeGreaterThan(godRayAddCpu(0.3, 1, frame, 0.2))
    }
  })
})

describe('reworked sun shafts: soft edges', () => {
  it('passes light through cloud continuously: no step anywhere between clear and solid', () => {
    for (const style of styles) {
      const power = GOD_RAY_LOOKS[style].cloudPower
      expect(cloudTransmittance(0, power)).toBe(1)
      expect(cloudTransmittance(1, power)).toBe(0)
      let last = 1
      for (let i = 1; i <= 200; i++) {
        const t = cloudTransmittance(i / 200, power)
        expect(t).toBeLessThanOrEqual(last)
        // The shipped mask went from open to shut over a fifth of this range; this never moves a twentieth in one step.
        expect(last - t).toBeLessThan(0.05)
        last = t
      }
      for (const opacity of [-3, Number.POSITIVE_INFINITY, 7]) expect(Number.isFinite(cloudTransmittance(opacity, power))).toBe(true)
    }
  })
  it('samples the way to the sun evenly: the second blur steps by exactly the first one\'s span', () => {
    for (const taps of [godRayTaps('lite'), godRayTaps('full')]) for (const style of styles) {
      const look = GOD_RAY_LOOKS[style]
      const c = godRayCascade(taps, look.length, look.falloff)
      expect(c.fineStep * taps).toBeCloseTo(c.coarseStep, 12)
      expect(c.coarseStep * taps).toBeCloseTo(look.length, 12)
      // Weights fall smoothly from 1 at the pixel to the look's falloff at the far end, never rising.
      expect(c.fineDecay).toBeLessThanOrEqual(1)
      expect(c.fineDecay).toBeGreaterThan(0.9)
      expect(Math.pow(c.coarseDecay, taps)).toBeCloseTo(look.falloff, 6)
    }
    // A broken tap count or falloff still gives finite steps.
    for (const c of [godRayCascade(0, 0.8, 0), godRayCascade(8, 0.8, 5)]) for (const n of Object.values(c)) expect(Number.isFinite(n)).toBe(true)
  })
  it('gives the sun a corona that only falls away from it, with no ring or edge', () => {
    for (const style of styles) {
      const frame = godRayFrame(style, 0.5, tuning())
      let last = Infinity
      for (let i = 0; i <= 400; i++) {
        const e = godRayEmitterCpu((i / 400) * Math.PI, frame)
        expect(Number.isFinite(e)).toBe(true)
        expect(e).toBeGreaterThanOrEqual(0)
        expect(e).toBeLessThanOrEqual(last + 1e-12)
        last = e
      }
    }
    expect(forwardLobe(1, 0.8)).toBeCloseTo(1, 9)
    for (const g of [0, 0.5, 0.9, 0.999, 1]) for (const cosine of [-1, 0, 1]) expect(Number.isFinite(forwardLobe(cosine, g))).toBe(true)
  })
  it('rolls off under the shoulder without a kink: equal to its input when faint, below the cap when bright', () => {
    expect(shoulder(1e-4, 1.5)).toBeCloseTo(1e-4, 6)
    let last = 0
    for (let x = 0; x < 50; x += 0.05) {
      const y = shoulder(x, 1.5)
      expect(y).toBeGreaterThanOrEqual(last)
      expect(y).toBeLessThan(1.5)
      last = y
    }
    expect(Number.isFinite(shoulder(3, 0))).toBe(true)
  })
  it('streaks with a pattern that averages 1 and is gentler than the shipped spokes', () => {
    for (const octaves of [2, 3] as const) {
      let sum = 0, n = 0, silkPeak = 0, cubedPeak = 0
      for (const phase of [0, 17.3, 41.9]) for (let t = 1000; t < 7000; t += 73) for (let a = 0; a < 180; a++) {
        const angle = (a / 180) * Math.PI * 2
        const silk = silkPatternCpu(Math.cos(angle), Math.sin(angle), t, phase, octaves)
        expect(Number.isFinite(silk)).toBe(true)
        expect(silk).toBeGreaterThanOrEqual(0)
        sum += silk; n++
        silkPeak = Math.max(silkPeak, silk)
        cubedPeak = Math.max(cubedPeak, sunburstPatternCpu(Math.cos(angle), Math.sin(angle), t, phase, octaves))
      }
      expect(sum / n).toBeGreaterThan(0.85)
      expect(sum / n).toBeLessThan(1.15)
      expect(silkPeak).toBeLessThan(cubedPeak)
      expect(SILK_MEAN[octaves]).toBeGreaterThan(0)
    }
  })
  it('falls back to the first look for a setting out of range', () => {
    expect([0, 1, 2, 3, 4, -1, Number.NaN, 2.4].map(godRayStyle)).toEqual([1, 1, 2, 3, 1, 1, 1, 2])
  })
})
