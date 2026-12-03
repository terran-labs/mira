import { afterEach, describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { AlienSkyMesh } from '../../src/world/sky/AlienSkyMesh'
import {
  AURORA_CYCLE_SECONDS,
  COMET_CYCLE_SECONDS,
  METEOR_LANES,
  applyWeatherQuery,
  auroraFrequency,
  cometFrequency,
  cometStrength,
  rareSkyEnvelope,
  sampleMeteorProfile,
} from '../../src/world/weather'

describe('weather rare auroras, comets, and shooting-star variation', () => {
  afterEach(() => {
    params.set(auroraFrequency.def.id, auroraFrequency.def.default)
    params.set(cometFrequency.def.id, cometFrequency.def.default)
    params.set(cometStrength.def.id, cometStrength.def.default)
  })

  it('registers rare configurable weather parameters and URL query overrides', () => {
    expect(auroraFrequency.def.group).toBe('Weather')
    expect(cometFrequency.def.group).toBe('Weather')
    expect(cometStrength.def.group).toBe('Weather')
    expect(auroraFrequency.def.default).toBeGreaterThan(0)
    expect(auroraFrequency.def.default).toBeLessThan(0.15)
    expect(cometFrequency.def.default).toBeGreaterThan(0)
    expect(cometFrequency.def.default).toBeLessThan(0.1)

    applyWeatherQuery('?aurora=1&comet=0.8')
    expect(auroraFrequency.value).toBe(1)
    expect(cometFrequency.value).toBeCloseTo(0.8, 6)
  })

  it('keeps auroras and comets off on most night cycles unless forced on', () => {
    let auroraHits = 0
    let cometHits = 0
    const sampleCycles = 120
    for (let k = 0; k < sampleCycles; k++) {
      const aMid = (k + 0.5) * AURORA_CYCLE_SECONDS
      const cMid = (k + 0.5) * COMET_CYCLE_SECONDS
      if (rareSkyEnvelope(aMid, AURORA_CYCLE_SECONDS, auroraFrequency.def.default, 91.7, 1.23) > 0.1) auroraHits++
      if (rareSkyEnvelope(cMid, COMET_CYCLE_SECONDS, cometFrequency.def.default, 137.3, 2.41) > 0.1) cometHits++
      expect(rareSkyEnvelope(aMid, AURORA_CYCLE_SECONDS, 0, 91.7, 1.23)).toBe(0)
      expect(rareSkyEnvelope(cMid, COMET_CYCLE_SECONDS, 0, 137.3, 2.41)).toBe(0)
    }

    // Slot 0 starts dark at default rarity so arriving at night stays calm unless forced.
    expect(rareSkyEnvelope(5, AURORA_CYCLE_SECONDS, auroraFrequency.def.default, 91.7, 1.23)).toBe(0)
    expect(rareSkyEnvelope(5, COMET_CYCLE_SECONDS, cometFrequency.def.default, 137.3, 2.41)).toBe(0)

    // Both trigger rarely across 120 cycles (well under 20% of cycles), while 1 forces immediate display.
    expect(auroraHits).toBeGreaterThan(0)
    expect(auroraHits).toBeLessThan(20)
    expect(cometHits).toBeGreaterThan(0)
    expect(cometHits).toBeLessThan(15)
    expect(rareSkyEnvelope(5, AURORA_CYCLE_SECONDS, 1, 91.7, 1.23)).toBe(1)
    expect(rareSkyEnvelope(5, COMET_CYCLE_SECONDS, 1, 137.3, 2.41)).toBe(1)
  })

  it('wires aurora and comet uniforms cleanly onto AlienSkyMesh', () => {
    const sky = new AlienSkyMesh()
    try {
      expect(Number.isFinite(sky.auroraFrequency.value)).toBe(true)
      expect(Number.isFinite(sky.cometFrequency.value)).toBe(true)
      expect(Number.isFinite(sky.cometStrength.value)).toBe(true)
      expect((sky.material as { colorNode?: unknown }).colorNode).toBeDefined()
    } finally {
      sky.geometry.dispose()
      if (Array.isArray(sky.material)) sky.material.forEach((m) => m.dispose())
      else sky.material.dispose()
    }
  })

  it('produces slower average shooting stars with varied duration, speed, and tail size', () => {
    const durations: number[] = []
    const speeds: number[] = []
    const tails: number[] = []
    const sizes: number[] = []
    for (let slot = 0; slot < 40; slot++) {
      for (let lane = 0; lane < METEOR_LANES.length; lane++) {
        const sample = sampleMeteorProfile(slot, lane)
        expect(Number.isFinite(sample.durationSeconds)).toBe(true)
        expect(Number.isFinite(sample.angularSpeed)).toBe(true)
        expect(Number.isFinite(sample.tailLength)).toBe(true)
        durations.push(sample.durationSeconds)
        speeds.push(sample.angularSpeed)
        tails.push(sample.tailLength)
        sizes.push(sample.sizeScale)
      }
    }

    const avg = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length
    const spanOf = (xs: number[]) => Math.max(...xs) - Math.min(...xs)

    // Prior fixed cadence was ~0.832 s at ~0.433 rad/s; new average is distinctly slower and longer.
    expect(avg(durations)).toBeGreaterThan(1.5)
    expect(avg(speeds)).toBeLessThan(0.25)

    // Visible spread across duration, speed, tail length, and scale.
    expect(spanOf(durations)).toBeGreaterThan(1.5)
    expect(spanOf(speeds)).toBeGreaterThan(0.12)
    expect(spanOf(tails)).toBeGreaterThan(0.06)
    expect(spanOf(sizes)).toBeGreaterThan(0.6)
  })
})
