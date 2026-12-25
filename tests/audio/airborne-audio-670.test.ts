/**
 * Airborne throttle audio warmth & distinct per-vehicle voice invariants (#670).
 *
 * Bugs these catch:
 * 1. Harsh high-pitched airborne buzzing/whining when holding throttle in midair on Buggy,
 *    Cyber, Hovercraft, Jet, or Omega.
 * 2. A motor as loud in the air as on the ground at full throttle, or silent there.
 * 3. Hovercraft pulsing during ordinary driving (#741).
 * 4. Single-frame audio snaps when transitioning between ground and air.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { GameAudio } from '../../src/audio'
import { Engine, motionMix, motorLevel, voiceProfile, type MotionAudio } from '../../src/audio/Engine'
import type { Vehicle } from '../../src/vehicles/Vehicle'
import { omegaMix } from '../../src/audio/omegaVoice'
import { engineIdle, engineRange, engineVolume, omegaAirWhine, omegaBaseHz, omegaResonance, omegaShimmer, omegaSpanHz } from '../../src/audio/params'

afterEach(() => {
  engineVolume.value = engineVolume.def.default
  engineIdle.value = engineIdle.def.default
  engineRange.value = engineRange.def.default
  omegaBaseHz.value = omegaBaseHz.def.default
  omegaSpanHz.value = omegaSpanHz.def.default
  omegaResonance.value = omegaResonance.def.default
  omegaShimmer.value = omegaShimmer.def.default
  omegaAirWhine.value = omegaAirWhine.def.default
})

function fakeEngineContext() {
  const filters: { type: string; frequency: { value: number; automationRate?: string }; Q: { value: number } }[] = []
  const oscillators: { type: string; frequency: { value: number }; detune: { value: number } }[] = []
  const gains: { gain: { value: number } }[] = []
  const param = (value: number) => {
    const p: {
      value: number
      automationRate?: string
      setTargetAtTime(v: number, t: number, c: number): void
      setValueAtTime(v: number, t: number): void
      linearRampToValueAtTime(v: number, t: number): void
      exponentialRampToValueAtTime(v: number, t: number): void
      cancelScheduledValues(): void
      cancelAndHoldAtTime?(): void
    } = {
      value,
      setTargetAtTime(v: number, t: number, c: number) {
        if (![v, t, c].every(Number.isFinite)) throw new TypeError('non-finite')
        p.value = v
      },
      setValueAtTime(v: number, t: number) {
        if (![v, t].every(Number.isFinite)) throw new TypeError('non-finite')
        p.value = v
      },
      linearRampToValueAtTime(v: number, t: number) {
        if (![v, t].every(Number.isFinite)) throw new TypeError('non-finite')
        p.value = v
      },
      exponentialRampToValueAtTime(v: number, t: number) {
        if (!(v > 0) || !Number.isFinite(t)) throw new RangeError('not positive')
        p.value = v
      },
      cancelScheduledValues() {},
    }
    return p
  }
  const node = <T extends object>(extra: T = {} as T) =>
    Object.assign(extra, {
      connect(to: object) { return to },
      disconnect() {},
    })
  const makeBuffer = (channels: number, length: number, sampleRate: number) => {
    const data = Array.from({ length: channels }, () => new Float32Array(length))
    return {
      numberOfChannels: channels,
      length,
      sampleRate,
      getChannelData: (c: number) => data[c],
    } as unknown as AudioBuffer
  }
  const context = {
    currentTime: 0,
    sampleRate: 24000,
    createBuffer: makeBuffer,
    createBufferSource: () => node({ buffer: null, loop: false, start() {}, stop() {}, onended: null }),
    createOscillator: () => {
      const o = node({ type: 'sine', frequency: param(440), detune: param(0), start() {}, stop() {}, onended: null })
      oscillators.push(o)
      return o
    },
    createGain: () => {
      const g = node({ gain: param(1) })
      gains.push(g)
      return g
    },
    createBiquadFilter: () => {
      const f = node({ type: 'lowpass', frequency: param(350), Q: param(1) })
      filters.push(f)
      return f
    },
  }
  return {
    context: context as unknown as BaseAudioContext,
    output: node() as unknown as AudioNode,
    filters,
    oscillators,
    gains,
  }
}

describe('airborne throttle audio warmth and per-vehicle voices (#670)', () => {
  it('reads only the local Buggy pedal direction accepted by its air gyro, even at zero spool', () => {
    const audio = Object.create(GameAudio.prototype) as GameAudio
    const buggy = {
      kind: 'buggy', wheelsGrounded: 0, wingsOpen: false, zorbed: false,
      body: { linvel: () => ({ x: 55, y: 0, z: 0 }) }, object: { position: { x: 0, y: 10, z: 0 } },
      input: { y: 1, brakes: false }, zorb: { followsRemotePose: false }, unloadedWheelSpeed: 25,
      airAttitude: { airTime: .3, spool: 0, forwardArmed: false, reverseArmed: false },
    }
    const sample: MotionAudio = { speed: 0, throttle: 0, airborne: false }
    const read = (local = true) => audio['readVehicle'](buggy as unknown as Vehicle, sample, local)
    expect(read().airDrive).toBeUndefined()
    expect(sample.throttle).toBe(1)

    buggy.airAttitude.forwardArmed = true
    expect(read().airDrive).toBe(1)
    expect(sample.airSpool).toBe(0)
    buggy.input.y = 0
    expect(read().airDrive).toBeUndefined()
    buggy.input.y = -.5
    expect(read().airDrive).toBeUndefined()
    buggy.airAttitude.reverseArmed = true
    buggy.kind = 'buggy-syn3h'
    expect(read().airDrive).toBe(.5)
    expect(sample.throttle).toBe(-.5)

    buggy.input.brakes = true
    expect(read().airDrive).toBeUndefined()
    expect(sample.throttle).toBe(-.5)
    buggy.input.brakes = false
    buggy.wingsOpen = true
    expect(read().airDrive).toBeUndefined()
    buggy.wingsOpen = false
    buggy.wheelsGrounded = 1
    expect(read().airDrive).toBeUndefined()
    buggy.wheelsGrounded = 0
    expect(read(false).airDrive).toBeUndefined()
    buggy.zorb.followsRemotePose = true
    expect(read().airDrive).toBeUndefined()
    buggy.zorb.followsRemotePose = false
    expect(read().airDrive).toBe(.5)
    buggy.airAttitude.airTime = NaN
    expect(read().airDrive).toBeUndefined()
    buggy.airAttitude.airTime = 0
    expect(read().airDrive).toBeUndefined()
  })

  it('brings up both Buggy motor layers on an armed press while pitch follows the wheels', () => {
    const { context, output } = fakeEngineContext()
    const engine = new Engine(context, output)
    const tone = engine['tone'].gain, roar = engine['roar'].gain
    const attack = vi.spyOn(tone, 'setTargetAtTime')
    const held: MotionAudio = { kind: 'buggy', speed: 55, throttle: 1, airborne: true, airSpool: 0, wheelSpeed: 25 }
    try {
      engine.update(held, true, 0)
      const coastTone = tone.value, coastRoar = roar.value
      const normalAttack = attack.mock.lastCall![2]
      const driven = { ...held, airDrive: 1 }
      engine.update(driven, true, .02)
      expect(tone.value).toBeGreaterThan(coastTone)
      expect(roar.value).toBeGreaterThan(coastRoar)
      expect(attack.mock.lastCall![2]).toBeLessThan(normalAttack)
      expect(voiceProfile(driven).pitch).toBe(voiceProfile(held).pitch)

      const spooled = { ...driven, airSpool: 1 }
      engine.update(spooled, true, .4)
      const steadyTone = tone.value
      const ground = { ...spooled, airborne: false }
      expect(steadyTone).toBeLessThan(motionMix(ground).engine * voiceProfile(ground).tone)
      expect(steadyTone).toBeGreaterThan(motionMix(spooled).engine * voiceProfile({ ...spooled, airDrive: 0 }).tone)
      expect(voiceProfile(spooled).pitch).toBeGreaterThan(voiceProfile({ ...spooled, wheelSpeed: 0 }).pitch)
      engine.update({ ...held, throttle: 0 }, true, .42)
      expect(tone.value).toBe(coastTone)
      expect(attack.mock.lastCall![2]).toBe(normalAttack)
      engine.update({ ...spooled, wings: true }, true, .44)
      expect(tone.value).toBe(0)
    } finally { engine.dispose() }
  })

  it('reads Cyber pedal load with fuelled thrusters, and wheel spool only in wheel attitude mode', () => {
    const audio = Object.create(GameAudio.prototype) as GameAudio
    const cyber = {
      kind: 'cyber', wheelsGrounded: 0, wingsOpen: false, hasThrusters: true, thrusterFuel: 1,
      body: { linvel: () => ({ x: 55, y: 0, z: 0 }) }, object: { position: { x: 0, y: 10, z: 0 } },
      input: { y: 0, brakes: false }, airAttitude: { spool: 0 }, unloadedWheelSpeed: 25,
      zorb: { followsRemotePose: false },
    }
    const sample = { speed: 0, throttle: 0, airborne: false }
    const read = () => audio['readVehicle'](cyber as unknown as Vehicle, sample)
    const coast = voiceProfile(read()).pitch
    cyber.input.y = 1
    expect(read().airSpool).toBeUndefined()
    expect(voiceProfile(read()).pitch).toBeGreaterThan(coast)
    cyber.input.brakes = true
    expect(read().throttle).toBe(1)
    expect(voiceProfile(read()).pitch).toBe(coast)
    cyber.input.brakes = false

    cyber.thrusterFuel = 0
    expect(voiceProfile(read()).pitch).toBe(coast)
    cyber.airAttitude.spool = 1
    expect(read().wheelSpeed).toBe(cyber.unloadedWheelSpeed)
    expect(voiceProfile(read()).pitch).toBeGreaterThan(coast)
    cyber.hasThrusters = false
    cyber.thrusterFuel = 1
    expect(read().airSpool).toBe(cyber.airAttitude.spool)
    cyber.input.brakes = true
    expect(read().airSpool).toBe(0)
    expect(voiceProfile(read()).pitch).toBe(coast)

    cyber.zorb.followsRemotePose = true
    cyber.input.brakes = false
    expect(read().airSpool).toBeUndefined()
    expect(read().wheelSpeed).toBe(0)
    expect(voiceProfile(read()).pitch).toBeGreaterThan(coast)
    cyber.input.brakes = true
    expect(voiceProfile(read()).pitch).toBe(coast)
  })

  it.each(['buggy-classic', 'buggy-syn3h', 'cyber'])('%s follows airborne gyro spool and wheel speed through pedal release', kind => {
    const held: MotionAudio = { kind, speed: 18, throttle: 1, airborne: true, airSpool: 0, wheelSpeed: 44 }
    const coast = { ...held, throttle: 0, wheelSpeed: 0 }
    expect(voiceProfile(held)).toEqual(voiceProfile(coast))
    expect(motionMix(held)).toEqual(motionMix(coast))

    const spooled = { ...held, airSpool: 1 }
    expect(voiceProfile(spooled).pitch).toBeGreaterThan(voiceProfile(held).pitch)
    expect(voiceProfile(spooled).pitch).toBeGreaterThan(voiceProfile({ ...spooled, wheelSpeed: 0 }).pitch)
    expect(motionMix(spooled).engine).toBeGreaterThan(motionMix(held).engine)
    expect(voiceProfile({ ...spooled, throttle: -1, wheelSpeed: -44 })).toEqual(voiceProfile(spooled))

    const releasing = { ...spooled, throttle: 0, airSpool: 0.5 }
    expect(voiceProfile(releasing).pitch).toBeGreaterThan(voiceProfile(coast).pitch)
    expect(voiceProfile(releasing).pitch).toBeLessThan(voiceProfile(spooled).pitch)
    expect(motionMix(releasing).engine).toBeGreaterThan(motionMix(coast).engine)

    const fast = { ...spooled, speed: 65 }
    const lagging = { ...fast, wheelSpeed: 22 }
    const fastCoast = { ...fast, throttle: 0, airSpool: 0 }
    expect(voiceProfile(lagging).pitch).toBeGreaterThan(voiceProfile(fastCoast).pitch)
    expect(voiceProfile(fast).pitch).toBeGreaterThan(voiceProfile(lagging).pitch)

    const landed = { ...spooled, airborne: false }
    const loaded = { ...landed, airSpool: undefined, wheelSpeed: undefined }
    expect(voiceProfile(landed)).toEqual(voiceProfile(loaded))
    expect(motionMix(landed)).toEqual(motionMix(loaded))
  })

  it('is lower, warmer and quieter in the air than on the ground, and never silent', () => {
    for (const kind of ['buggy-syn3h', 'buggy-classic', 'cyber'] as const) {
      const ground: MotionAudio = { kind, speed: 45, throttle: 1, airborne: false, wings: false }
      const air: MotionAudio = { ...ground, airborne: true }
      const gProf = voiceProfile(ground), aProf = voiceProfile(air)
      const gToneGain = motionMix(ground).engine * gProf.tone, aToneGain = motionMix(air).engine * aProf.tone
      expect(aProf.pitch, `${kind} pitch`).toBeGreaterThan(0)
      expect(aProf.pitch, `${kind} pitch`).toBeLessThan(gProf.pitch)
      expect(aProf.toneCutoff, `${kind} warmth`).toBeLessThan(gProf.toneCutoff)
      expect(aToneGain, `${kind} level`).toBeLessThan(gToneGain)
      expect(aToneGain, `${kind} stays audible`).toBeGreaterThan(0)
    }
    const hoverGround = voiceProfile({ kind: 'hovercraft', speed: 40, throttle: 1, airborne: false })
    const hoverAir = voiceProfile({ kind: 'hovercraft', speed: 40, throttle: 1, airborne: true })
    expect(hoverAir.tone).toBeGreaterThan(0)
    expect(hoverAir.tone).toBeLessThan(hoverGround.tone)
    expect(hoverAir.toneCutoff).toBeLessThan(hoverGround.toneCutoff)

    // Rey remains silent on Engine motor bus (no whine).
    expect(motorLevel({ kind: 'rey', speed: 25, throttle: 1, airborne: true })).toBe(0)
  })

  it('swells the Omega turbine in the air and keeps it quieter than full throttle on the ground', () => {
    omegaAirWhine.value = omegaAirWhine.def.default
    for (const speed of [14, 35, 42]) {
      const ground = omegaMix({ speed, throttle: 1, grounded: true, submerged: 0, roofOpen: 0, crab: 0 }, 0, true)
      const airSpool = omegaMix({ speed, throttle: 1, grounded: false, submerged: 0, roofOpen: 0, crab: 0, wheelSpeed: 42, airSpool: 1 }, 0, true)
      const airGrace = omegaMix({ speed, throttle: 1, grounded: false, submerged: 0, roofOpen: 0, crab: 0, wheelSpeed: 42, airSpool: 0 }, 0, true)

      const airTotal = airSpool.hum + airSpool.whine
      const groundTotal = ground.hum + ground.whine
      expect(Number.isFinite(airTotal)).toBe(true)
      expect(airTotal, `speed=${speed} airborne under grounded`).toBeLessThan(groundTotal)
      // Still swells clearly in character above airborne grace window.
      expect(airSpool.hum).toBeGreaterThan(airGrace.hum)
      expect(airSpool.whine).toBeGreaterThan(airGrace.whine)
    }
  })

  it('glides from ground to air without a jump, and never pulses the Hovercraft', () => {
    const { context, output } = fakeEngineContext()
    const engine = new Engine(context, output)
    // The engine's own nodes by name, so adding a node to the voice does not move them.
    const { toneFilter, pulseDepth, tone, roar } = engine as unknown as { toneFilter: BiquadFilterNode; pulseDepth: GainNode; tone: GainNode; roar: GainNode }
    try {
      const drive = { kind: 'buggy-syn3h', speed: 45, throttle: 1, wings: false }
      engine.update({ ...drive, airborne: false }, true, 1.0)
      const ground = toneFilter.frequency.value
      engine.update({ ...drive, airborne: true }, true, 1.016)
      const firstFrame = toneFilter.frequency.value
      for (let t = 1.05; t <= 2.2; t += 0.05) engine.update({ ...drive, airborne: true }, true, t)
      const settled = toneFilter.frequency.value
      // The first frame in the air is part of the way there, not all of it.
      expect(firstFrame).toBeLessThan(ground)
      expect(firstFrame).toBeGreaterThan(settled)

      // The pulse the Buggy left running stops for the Hovercraft, over ground and in the air (#741).
      expect(pulseDepth.gain.value).toBeGreaterThan(0)
      for (const [airborne, now] of [[false, 2.25], [true, 3.2]] as const) {
        engine.update({ kind: 'hovercraft', speed: 55, throttle: 1, airborne }, true, now)
        expect(pulseDepth.gain.value).toBe(0)
        expect(tone.gain.value).toBeGreaterThan(0)
        expect(roar.gain.value).toBeGreaterThan(0)
      }
    } finally {
      engine.dispose(true)
    }
  })
})
