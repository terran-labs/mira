/**
 * Issue #188: undersea bioluminescence resting glow, staggered multi-frequency swells,
 * proximity/contact/laser flash reactivity, and #796 pause-freeze non-regression.
 */
import * as THREE from 'three/webgpu'
import { afterEach, describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { qualityLevel } from '../../src/core/quality'
import { DISTURBANCE_LASER, emitDisturbance, onDisturbance } from '../../src/world/disturbance'
import {
  AbyssalFauna,
  AbyssalField,
  FAUNA_FLASH_SLOTS,
  FAUNA_FLASH_TTL,
  FLASH_REACH,
  MANTA_REST_FLOOR,
  clearFaunaFlashes,
  collectFaunaFlashes,
  decayFaunaFlashes,
  emitFaunaFlash,
  mantaSwellAt,
  stimulusResponse,
  type FaunaStimulus,
  type FaunaWater,
} from '../../src/world/water/AbyssalFauna'

const SIZE = 880
const deepWater: FaunaWater = {
  heightAt: () => -30,
  liquidKindAt: () => 'water',
  liquidHeightAt: () => 0,
  liquidLevelAt: () => 0,
}

afterEach(() => {
  clearFaunaFlashes()
})

describe('undersea bioluminescence symphony and multi-stimulus reactivity (#188)', () => {
  it('keeps manta resting glow calm, peaks on staggered two-frequency swells, and reaches full brightness when flared', () => {
    let minA = Infinity, maxA = -Infinity, sumA = 0, diffCount = 0
    const samples = 600
    for (let i = 0; i < samples; i++) {
      const t = i * 0.5
      const a = mantaSwellAt(t, 0.17, 0.31, 0.12, 0)
      const b = mantaSwellAt(t, 0.79, 0.83, 0.67, 0)
      expect(a).toBeGreaterThanOrEqual(MANTA_REST_FLOOR - 1e-9)
      expect(a).toBeLessThanOrEqual(1 + 1e-9)
      if (a < minA) minA = a
      if (a > maxA) maxA = a
      sumA += a
      if (Math.abs(a - b) > 0.12) diffCount++
    }
    // Resting floor stays near MANTA_REST_FLOOR (0.3) while occasional swells rise high, and mean stays calm.
    expect(minA).toBeLessThan(MANTA_REST_FLOOR + 0.08)
    expect(maxA).toBeGreaterThan(0.85)
    expect(sumA / samples).toBeLessThan(0.65)
    // Two distinct organisms play out of step across time.
    expect(diffCount).toBeGreaterThan(samples * 0.4)
    // Interactive flare immediately drives full peak brightness even at a resting trough.
    expect(mantaSwellAt(0, 0.17, 0.31, 0.12, 1)).toBeCloseTo(1, 5)
  })

  it('reacts to parked proximity, physical brush contact, and pure-light laser flashes without pushing creatures on light-only flashes', () => {
    const out = { flare: 0, x: 0, y: 0, z: 0 }
    const base: FaunaStimulus = { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, fx: 0, fy: 0, fz: -1, beam: 0, radius: 2.2 }

    // 1. Parked vehicle (speed 0, headlights off) gently wakes a nearby creature.
    const parked = stimulusResponse(0, 0, 5.2, 1, base, out)
    expect(parked.flare).toBeGreaterThan(0.05)
    expect(parked.flare).toBeLessThan(0.5)

    // 2. Physical brush / contact wakes it fully.
    const brush = stimulusResponse(0, 0, 3.0, 1, base, out)
    expect(brush.flare).toBeCloseTo(1, 5)
    expect(Math.hypot(brush.x, brush.y, brush.z)).toBeGreaterThan(0)

    // 3. Pure-light laser / plasma flash (radius 0, presence 0) wakes within FLASH_REACH with zero hull push.
    const flashStim: FaunaStimulus = {
      x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, fx: 0, fy: 0, fz: -1, beam: 0, radius: 0, presence: 0, flash: 0.9,
    }
    const nearFlash = stimulusResponse(3, 0, 0, 1, flashStim, out)
    expect(nearFlash.flare).toBeGreaterThan(0.65)
    expect(nearFlash.x).toBe(0)
    expect(nearFlash.y).toBe(0)
    expect(nearFlash.z).toBe(0)

    // Outside FLASH_REACH, the flash has zero effect.
    const farFlash = stimulusResponse(FLASH_REACH + 1, 0, 0, 1, flashStim, out)
    expect(farFlash.flare).toBe(0)
  })

  it('queues, coalesces, wraps across tile seams, and decays underwater fauna flashes into creature flare', () => {
    const field = new AbyssalField(deepWater, SIZE)
    const eye = { x: 0, y: -12, z: 0 }
    field.step(0, eye, [], 1)
    expect(field.jellyCount).toBeGreaterThan(0)
    const jx = field.jellyAt[0], jy = field.jellyAt[1], jz = field.jellyAt[2]

    // Resting jelly starts with zero flare and distinct phases across its swarm.
    expect(field.jellyPose[3]).toBe(0)
    const phases = new Set<number>()
    for (let i = 0; i < field.jellyCount; i++) phases.add(Math.round(field.jellyPose[i * 4 + 2] * 1e4))
    expect(phases.size).toBeGreaterThan(1)

    // Emit flash wrapped one whole tile away (+SIZE) to verify seam wrapping, plus a nearby point that coalesces.
    emitFaunaFlash(jx + SIZE, jy, jz, 0.95)
    emitFaunaFlash(jx + SIZE + 1.0, jy, jz, 0.85)
    const collected: FaunaStimulus[] = []
    expect(collectFaunaFlashes(0, eye.x, eye.y, eye.z, SIZE, collected)).toBe(1)
    expect(collected[0].x).toBeCloseTo(jx + 1.0, 3)
    expect(collected[0].flash).toBeCloseTo(0.95, 3)

    // Feed flash frames into AbyssalField: jelly lights up rapidly without moving off its resting drift path.
    for (let i = 0; i < 15; i++) {
      collected.length = 0
      collectFaunaFlashes(0.016, eye.x, eye.y, eye.z, SIZE, collected)
      field.step(0.016, eye, collected, 1)
    }
    const peakFlare = field.jellyPose[3]
    expect(peakFlare).toBeGreaterThan(0.35)

    // Once the flash expires across frames, creature flare decays smoothly back toward calm rest.
    for (let i = 0; i < 4; i++) decayFaunaFlashes(0.2)
    collected.length = 0
    expect(collectFaunaFlashes(0.016, eye.x, eye.y, eye.z, SIZE, collected)).toBe(0)
    for (let i = 0; i < 25; i++) field.step(0.1, eye, [], 1)
    expect(field.jellyPose[3]).toBeLessThan(peakFlare * 0.3)

    // Pool capacity stays strictly bounded even under heavy barrage.
    for (let k = 0; k < 20; k++) emitFaunaFlash(k * 10, -10, 0, 0.9)
    collected.length = 0
    expect(collectFaunaFlashes(0, 0, -10, 0, SIZE, collected)).toBeLessThanOrEqual(FAUNA_FLASH_SLOTS)
  })

  it('preserves #796 pause freeze on both active flashes and abyssal fauna, and respects disturbance wiring', () => {
    const level = qualityLevel.value
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera()
    camera.position.set(0, -12, 0)
    const fauna = new AbyssalFauna(scene, { ...deepWater, size: SIZE, wrapSize: SIZE }, camera)
    let heard = 0
    const unsub = onDisturbance((x, y, z, radius, _src, kind) => {
      if (kind === DISTURBANCE_LASER && y < 0) {
        heard++
        emitFaunaFlash(x, y, z, Math.min(1, radius * 0.6))
      }
    })
    try {
      params.set('gfx.quality', 3)
      fauna.update(0.016, [])
      expect(fauna.field.jellyCount).toBeGreaterThan(0)
      const jx = fauna.field.jellyAt[0], jy = fauna.field.jellyAt[1], jz = fauna.field.jellyAt[2]

      emitDisturbance(jx, jy, jz, 1.5, 0, DISTURBANCE_LASER)
      expect(heard).toBe(1)

      // During pause (dt === 0), neither flash TTL nor creature positions/flare advance.
      const beforeAt = Float32Array.from(fauna.field.jellyAt.subarray(0, fauna.field.jellyCount * 4))
      const beforePose = Float32Array.from(fauna.field.jellyPose.subarray(0, fauna.field.jellyCount * 4))
      const beforeFlashes: FaunaStimulus[] = []
      collectFaunaFlashes(0, 0, -12, 0, SIZE, beforeFlashes)
      expect(beforeFlashes).toHaveLength(1)
      const flashStrengthBefore = beforeFlashes[0].flash

      for (let i = 0; i < 10; i++) {
        const pausedFlashes: FaunaStimulus[] = []
        collectFaunaFlashes(0, 0, -12, 0, SIZE, pausedFlashes)
        expect(pausedFlashes[0].flash).toBe(flashStrengthBefore)
        fauna.update(0, pausedFlashes)
      }
      for (let i = 0; i < beforeAt.length; i++) {
        expect(fauna.field.jellyAt[i]).toBe(beforeAt[i])
        expect(fauna.field.jellyPose[i]).toBe(beforePose[i])
      }
    } finally {
      unsub()
      fauna.dispose()
      params.set('gfx.quality', level)
    }
  })
})
