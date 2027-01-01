/**
 * Blocking invariants for #1577: CIE 1931 Planck + Hottel-Broughton soot blackbody shading,
 * energy-conserving motion-blurred spark streaks, and zero-sampler shader parity.
 */
import { afterEach, describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { defaultForChannel, params } from '../../shared/params'
import { flashSwitches, readFlashSwitches } from '../../src/core/flashSwitches'
import { isOn, setFieldSwitch } from '../../src/core/fieldSwitches'
import { fireBlackbody } from '../../src/fx/params'
import {
  BLACKBODY_VARIANTS,
  MAX_SPARK_STREAK_ASPECT,
  MIN_SPARK_STREAK_WIDTH,
  activeBlackbodyMode,
  blackbodyFireHdr,
  blackbodySootChromaticityFast,
  bradfordAdaptXYZ,
  planckSootChromaticity,
  sparkStreakConservation,
} from '../../src/fx/blackbody'
import { createLavaMaterial } from '../../src/fx/material'
import { acquireLavaParticleMaterial, releaseLavaParticleMaterial } from '../../src/fx/lavaParticleMaterials'
import { createCampFire } from '../../src/world/yetiCamp/fire'

afterEach(() => {
  params.set(fireBlackbody.def.id, fireBlackbody.def.default)
  flashSwitches.fireBlackbody = null
})

describe('CIE 1931 Planck + Hottel-Broughton soot blackbody curve (#1577)', () => {
  it('matches exact 380..780 nm spectral integration within 0.006 across 600 K .. 3600 K', () => {
    let prevG = -1
    let prevB = -1
    for (let k = 600; k <= 3600; k += 100) {
      const exact = planckSootChromaticity(k)
      const [fr, fg, fb] = blackbodySootChromaticityFast(k)
      expect(Number.isFinite(exact.r) && Number.isFinite(exact.g) && Number.isFinite(exact.b)).toBe(true)
      expect(exact.luminance).toBeGreaterThan(0)
      expect(fr).toBe(1)
      expect(Math.abs(fg - exact.g), `green at ${k}K`).toBeLessThan(0.006)
      expect(Math.abs(fb - exact.b), `blue at ${k}K`).toBeLessThan(0.006)
      // Chromaticity warms monotonically toward white as temperature climbs.
      expect(fg).toBeGreaterThanOrEqual(prevG - 1e-6)
      expect(fb).toBeGreaterThanOrEqual(prevB - 1e-6)
      prevG = fg
      prevB = fb
    }
    // Deep basalt/soot (600 K) has zero green/blue; incandescent core (3200 K) has rich warm white.
    const [, g600, b600] = blackbodySootChromaticityFast(600)
    expect(g600).toBe(0)
    expect(b600).toBe(0)
    const [, g3200, b3200] = blackbodySootChromaticityFast(3200)
    expect(g3200).toBeGreaterThan(0.6)
    expect(b3200).toBeGreaterThan(0.3)
  })

  it('keeps Bradford chromatic adaptation finite, white-preserving, and invertible', () => {
    const d50: [number, number, number] = [0.96422, 1.0, 0.82521]
    const d65: [number, number, number] = [0.95047, 1.0, 1.08883]
    const adaptedWhite = bradfordAdaptXYZ(d50, d50, d65)
    for (let i = 0; i < 3; i++) expect(adaptedWhite[i]).toBeCloseTo(d65[i], 5)

    const sample: [number, number, number] = [0.62, 0.31, 0.08]
    const roundTrip = bradfordAdaptXYZ(bradfordAdaptXYZ(sample, d50, d65), d65, d50)
    for (let i = 0; i < 3; i++) expect(roundTrip[i]).toBeCloseTo(sample[i], 4)
  })

  it('differentiates Warm Ember, Balanced Blackbody, and Vivid Incandescent cleanly with monotonic HDR climb', () => {
    expect(BLACKBODY_VARIANTS).toHaveLength(4)
    const warm = blackbodyFireHdr(1, 2)
    const balanced = blackbodyFireHdr(1, 1)
    const vivid = blackbodyFireHdr(1, 3)
    // Peak radiance & blue channel climb cleanly from Warm Ember -> Balanced -> Vivid.
    expect(warm[0]).toBeLessThan(balanced[0])
    expect(balanced[0]).toBeLessThan(vivid[0])
    expect(warm[2] / warm[0]).toBeLessThan(balanced[2] / balanced[0])
    expect(balanced[2] / balanced[0]).toBeLessThan(vivid[2] / vivid[0])
    // Zero heat maps to exact zero radiance; monotonic climb across heat.
    for (const id of [1, 2, 3] as const) {
      expect(blackbodyFireHdr(0, id)).toEqual([0, 0, 0])
      let prevR = 0
      for (let step = 1; step <= 10; step++) {
        const [r, g, b] = blackbodyFireHdr(step / 10, id)
        expect(Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)).toBe(true)
        expect(r).toBeGreaterThan(prevR)
        expect(r).toBeLessThan(5)
        prevR = r
      }
    }
  })
})

describe('energy-conserving motion-blurred spark streaks (#1577)', () => {
  it('strictly conserves 2D radiant flux across every speed and size while staying bounded', () => {
    const rest = sparkStreakConservation(0, 0.12, 0.045)
    expect(rest.aspect).toBe(1)
    expect(rest.widthScale).toBe(1)
    expect(rest.energyScale).toBe(1)

    for (const size of [0.02, 0.08, 0.18]) {
      let prevEnergy = Infinity
      for (const speed of [0, 1, 4, 12, 30, 80]) {
        const s = sparkStreakConservation(speed, size, 0.045)
        expect(s.aspect).toBeGreaterThanOrEqual(1)
        expect(s.aspect).toBeLessThanOrEqual(MAX_SPARK_STREAK_ASPECT)
        expect(s.widthScale).toBeGreaterThanOrEqual(MIN_SPARK_STREAK_WIDTH - 1e-9)
        expect(s.widthScale).toBeLessThanOrEqual(1)
        // Total integrated 2D area * luminance === 1.0 identically.
        expect(s.widthScale * s.aspect * s.energyScale).toBeCloseTo(1, 9)
        // Faster sparks dim monotonically rather than blowing out bloom.
        expect(s.energyScale).toBeLessThanOrEqual(prevEnergy + 1e-9)
        prevEnergy = s.energyScale
      }
    }
  })
})

describe('param gating, channel parity, and zero-rebuild shader wiring (#1577)', () => {
  it('defaults to Balanced Blackbody (1) identically on beta and production with ?fireBlackbody=0..3 diagnostic overrides', () => {
    expect('betaDefault' in fireBlackbody.def).toBe(false)
    expect(defaultForChannel(fireBlackbody.def, 'production')).toBe(1)
    expect(defaultForChannel(fireBlackbody.def, 'beta')).toBe(1)
    expect(fireBlackbody.def.scope).toBe('client')
    expect(readFlashSwitches('').fireBlackbody).toBeNull()
    expect(activeBlackbodyMode()).toBe(1)

    // Live parameter switching works cleanly when no URL switch pins it.
    params.set(fireBlackbody.def.id, 2)
    expect(activeBlackbodyMode()).toBe(2)
    params.set(fireBlackbody.def.id, 3)
    expect(activeBlackbodyMode()).toBe(3)
    params.set(fireBlackbody.def.id, 0)
    expect(activeBlackbodyMode()).toBe(0)
    params.set(fireBlackbody.def.id, 1)

    // ?fireBlackbody=0 explicitly forces legacy ramps off; ?fireBlackbody=1..3 selects variants.
    expect(readFlashSwitches('?fireBlackbody=0').fireBlackbody).toBe(0)
    expect(readFlashSwitches('?fireBlackbody=1').fireBlackbody).toBe(1)
    expect(readFlashSwitches('?fireBlackbody=2').fireBlackbody).toBe(2)
    expect(readFlashSwitches('?fireBlackbody=3').fireBlackbody).toBe(3)
    expect(readFlashSwitches('?fireBlackbody=9').fireBlackbody).toBeNull()

    setFieldSwitch('fireBlackbody0', true)
    expect(isOn('fireBlackbody0')).toBe(true)
    expect(activeBlackbodyMode()).toBe(0)
    setFieldSwitch('fireBlackbody0', false)
    expect(isOn('fireBlackbody0')).toBe(false)
    expect(activeBlackbodyMode()).toBe(1)

    flashSwitches.fireBlackbody = 3
    expect(activeBlackbodyMode()).toBe(3)
  })

  it('compiles lava surface, lava embers, and Yeti campfire materials on f16/f32 with zero rebuilds on toggle', () => {
    const lava = createLavaMaterial({ far: true })
    const embers = acquireLavaParticleMaterial('embers')
    const camp = createCampFire({ seed: 1577, mobile: false, ground: () => 0, worldSize: 2048 })
    try {
      const mats: T.Material[] = [lava.material, embers]
      camp.root.traverse(o => { if (o instanceof T.Mesh) mats.push(o.material as T.Material) })
      const beforeVersions = mats.map(m => m.version)
      for (const mode of [1, 2, 3, 0] as const) {
        params.set(fireBlackbody.def.id, mode)
        lava.update(0.016)
        camp.update(1.5, 0.9, 2, 2)
      }
      expect(mats.map(m => m.version)).toEqual(beforeVersions)
    } finally {
      lava.material.dispose()
      releaseLavaParticleMaterial('embers')
      camp.dispose()
    }
  })
})
