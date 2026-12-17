/**
 * Airborne throttle audio warmth & distinct per-vehicle voice invariants (#670).
 *
 * Bugs these catch:
 * 1. Harsh high-pitched airborne buzzing/whining when holding throttle in midair on Buggy,
 *    Cyber, Hovercraft, Jet, or Omega.
 * 2. Airborne wheeled motor gain failing to duck noticeably below grounded full throttle (<= 0.65x).
 * 3. Hovercraft losing its signature sub-bass repulsor throb when leaving the ground, or Jet's
 *    repulsor field beating statically at 147 Hz against its turbine fundamental.
 * 4. Cyber cold-gas Q/E thrusters reverting to a piercing 1.8 to 3.3 kHz hiss.
 * 5. Single-frame audio snaps when transitioning between ground and air.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { GameAudio } from '../../src/audio'
import { Engine, motionMix, motorLevel, voiceProfile, type MotionAudio } from '../../src/audio/Engine'
import type { Vehicle } from '../../src/vehicles/Vehicle'
import { OmegaVoice, omegaMix } from '../../src/audio/omegaVoice'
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

  it('keeps airborne fundamentals and tone cutoffs warm and attenuates airborne wheeled motor gain <= 0.65x grounded', () => {
    const wheeledKinds = ['buggy-syn3h', 'buggy-classic', 'cyber'] as const
    for (const kind of wheeledKinds) {
      const groundMotion: MotionAudio = { kind, speed: 45, throttle: 1, airborne: false, wings: false }
      const airMotion: MotionAudio = { kind, speed: 45, throttle: 1, airborne: true, wings: false }
      const gProf = voiceProfile(groundMotion)
      const aProf = voiceProfile(airMotion)
      const gMix = motionMix(groundMotion)
      const aMix = motionMix(airMotion)

      // Airborne fundamental drops well below high-pitched buzz range.
      expect(aProf.pitch, `${kind} airborne pitch`).toBeLessThanOrEqual(215)
      expect(aProf.pitch, `${kind} airborne < grounded pitch`).toBeLessThan(gProf.pitch)
      // Dedicated tone lowpass stays warm in midair (<= 550 Hz).
      expect(aProf.toneCutoff, `${kind} airborne toneCutoff`).toBeLessThanOrEqual(550)
      expect(aProf.toneCutoff, `${kind} airborne warmer than grounded`).toBeLessThan(gProf.toneCutoff)
      // Airborne wheeled motor gain is strictly lower than grounded full throttle (<= 0.65x).
      const gToneGain = gMix.engine * gProf.tone
      const aToneGain = aMix.engine * aProf.tone
      expect(aToneGain / gToneGain, `${kind} airborne/grounded tone ratio`).toBeLessThanOrEqual(0.65)
      expect(aToneGain, `${kind} stays audible`).toBeGreaterThan(0)
    }

    // Buggy airborne specifics: ~80..210 Hz pitch, flywheel wobble 14..22 Hz, low-mid air rush 450..850 Hz.
    const buggyAir = voiceProfile({ kind: 'buggy-syn3h', speed: 55, throttle: 1, airborne: true, wings: false })
    expect(buggyAir.pitch).toBeGreaterThanOrEqual(80)
    expect(buggyAir.pitch).toBeLessThanOrEqual(210)
    expect(buggyAir.toneCutoff).toBeLessThanOrEqual(520)
    expect(buggyAir.cutoff).toBeGreaterThanOrEqual(450)
    expect(buggyAir.cutoff).toBeLessThanOrEqual(850)
    expect(buggyAir.pulse).toBeGreaterThanOrEqual(14)
    expect(buggyAir.pulse).toBeLessThanOrEqual(22)
    expect(buggyAir.airPulseDepth).toBeGreaterThan(0.02)

    // Cyber airborne specifics: deeper ~60..165 Hz pitch, <= 480 Hz tone lowpass.
    const cyberAir = voiceProfile({ kind: 'cyber', speed: 55, throttle: 1, airborne: true })
    expect(cyberAir.pitch).toBeGreaterThanOrEqual(60)
    expect(cyberAir.pitch).toBeLessThanOrEqual(165)
    expect(cyberAir.toneCutoff).toBeLessThanOrEqual(480)

    // Hovercraft airborne specifics: preserves signature repulsor throb 0.10..0.14 at 26..40 Hz, warm <= 420 Hz tone, 350..750 Hz duct rush.
    const hoverGround = voiceProfile({ kind: 'hovercraft', speed: 40, throttle: 1, airborne: false })
    const hoverAir = voiceProfile({ kind: 'hovercraft', speed: 40, throttle: 1, airborne: true })
    expect(hoverAir.tone / hoverGround.tone).toBeLessThanOrEqual(0.65)
    expect(hoverAir.toneCutoff).toBeLessThanOrEqual(420)
    expect(hoverAir.cutoff).toBeGreaterThanOrEqual(350)
    expect(hoverAir.cutoff).toBeLessThanOrEqual(750)
    expect(hoverAir.pulse).toBeGreaterThanOrEqual(26)
    expect(hoverAir.pulse).toBeLessThanOrEqual(40)
    expect(hoverAir.airPulseDepth).toBeGreaterThanOrEqual(0.10)
    expect(hoverAir.airPulseDepth).toBeLessThanOrEqual(0.14)

    // Jet specifics: warm <= 380 Hz tone filter.
    const jetAir = voiceProfile({ kind: 'jet', speed: 55, throttle: 1, airborne: true, wings: true })
    expect(jetAir.toneCutoff).toBeLessThanOrEqual(380)

    // Rey remains silent on Engine motor bus (no whine).
    expect(motorLevel({ kind: 'rey', speed: 25, throttle: 1, airborne: true })).toBe(0)
  })

  it('keeps Omega airborne turbine swell warm, capped <= 360 Hz shimmer, and quieter than grounded full throttle', () => {
    omegaAirWhine.value = omegaAirWhine.def.default
    for (const speed of [14, 35, 42]) {
      const ground = omegaMix({ speed, throttle: 1, grounded: true, submerged: 0, roofOpen: 0, crab: 0 }, 0, true)
      const airSpool = omegaMix({ speed, throttle: 1, grounded: false, submerged: 0, roofOpen: 0, crab: 0, wheelSpeed: 42, airSpool: 1 }, 0, true)
      const airGrace = omegaMix({ speed, throttle: 1, grounded: false, submerged: 0, roofOpen: 0, crab: 0, wheelSpeed: 42, airSpool: 0 }, 0, true)

      expect(airSpool.whinePitch, `speed=${speed} whinePitch <= 360`).toBeLessThanOrEqual(360)
      expect(airSpool.humQ, `speed=${speed} warm humQ`).toBeLessThanOrEqual(2.5)
      expect(airSpool.humCutoff, `speed=${speed} warm humCutoff`).toBeLessThanOrEqual(720)
      // Airborne full-throttle total motor gain is strictly lower than grounded (<= 0.65x).
      const airTotal = airSpool.hum + airSpool.whine
      const groundTotal = ground.hum + ground.whine
      expect(airTotal / groundTotal, `speed=${speed} airborne/grounded total`).toBeLessThanOrEqual(0.65)
      // Still swells clearly in character above airborne grace window.
      expect(airSpool.hum).toBeGreaterThan(airGrace.hum)
      expect(airSpool.whine).toBeGreaterThan(airGrace.whine)
    }

    // OmegaVoice installs a warm lowpass filter (~700..900 Hz) on the whine shimmer chain.
    const { context, output, filters } = fakeEngineContext()
    const voice = new OmegaVoice(context, output)
    const whineFilter = filters[2]
    expect(whineFilter.type).toBe('lowpass')
    expect(whineFilter.frequency.value).toBeGreaterThanOrEqual(700)
    expect(whineFilter.frequency.value).toBeLessThanOrEqual(900)
    voice.dispose()
  })

  it('glides airborne transitions smoothly in Engine, tracks Jet sub-hum at 0.5x pitch, keeps Hovercraft air throb, and softens Cyber thrusters', () => {
    const { context, output, filters, oscillators, gains } = fakeEngineContext()
    const engine = new Engine(context, output)
    try {
      // filters[0] is toneFilter (lowpass Q=0.7), oscillators[0..1] are motor triangles, oscillators[3] is fieldOsc.
      const toneFilter = filters[0]
      expect(toneFilter.type).toBe('lowpass')
      expect(toneFilter.Q.value).toBeCloseTo(0.7, 5)
      expect(toneFilter.frequency.automationRate).toBe('k-rate')

      // Buggy grounded -> airborne transition glides smoothly rather than snapping in 1 frame.
      engine.update({ kind: 'buggy-syn3h', speed: 45, throttle: 1, airborne: false, wings: false }, true, 1.0)
      const groundCutoff = toneFilter.frequency.value
      const groundPitch = oscillators[0].frequency.value
      engine.update({ kind: 'buggy-syn3h', speed: 45, throttle: 1, airborne: true, wings: false }, true, 1.016)
      const step1Cutoff = toneFilter.frequency.value
      expect(step1Cutoff).toBeLessThan(groundCutoff)
      expect(step1Cutoff).toBeGreaterThan(560) // smooth partial glide, not instant snap
      // After ~1 s airborne, settled cleanly to warm airborne spectrum.
      for (let t = 1.05; t <= 2.2; t += 0.05) {
        engine.update({ kind: 'buggy-syn3h', speed: 45, throttle: 1, airborne: true, wings: false }, true, t)
      }
      expect(toneFilter.frequency.value).toBeLessThanOrEqual(525)
      expect(oscillators[0].frequency.value).toBeLessThan(groundPitch)
      expect(oscillators[0].frequency.value).toBeLessThanOrEqual(215)

      // Hovercraft airborne keeps non-zero pulseDepth repulsor throb even with dirt = 0.
      const pulseDepthGain = gains[9] // vehicleGain(0), tone(1), roar(2), dirt(3), wind(4), field(5), scrub(6), osc0g(7), osc1g(8), pulseDepth(9)
      for (let t = 2.25; t <= 3.2; t += 0.05) {
        engine.update({ kind: 'hovercraft', speed: 35, throttle: 1, airborne: true }, true, t)
      }
      expect(pulseDepthGain.gain.value).toBeGreaterThan(0.005)
      expect(toneFilter.frequency.value).toBeLessThanOrEqual(425)

      // Cyber Q/E cold-gas thruster band stays warm (900..1700 Hz instead of 1800..3300 Hz).
      const thrusterBand = filters.find(f => f.type === 'bandpass' && f.Q.value === 0.85)!
      expect(thrusterBand).toBeDefined()
      engine.update({ kind: 'cyber', speed: 30, throttle: 1, airborne: true, thrusterLoad: 1 }, true, 3.3)
      expect(thrusterBand.frequency.value).toBeGreaterThanOrEqual(900)
      expect(thrusterBand.frequency.value).toBeLessThanOrEqual(1700)

      // Jet field oscillator tracks 0.5x turbine fundamental (~50..85 Hz), not static 147 Hz.
      const fieldOsc = oscillators[3]
      engine.update({ kind: 'jet', speed: 50, throttle: 1, airborne: true, wings: true, repulsorLoad: 0.8 }, true, 3.4)
      const jetPitch = oscillators[0].frequency.value
      expect(fieldOsc.frequency.value).toBeCloseTo(jetPitch * 0.5, 2)
      expect(fieldOsc.frequency.value).toBeGreaterThanOrEqual(45)
      expect(fieldOsc.frequency.value).toBeLessThanOrEqual(95)
      expect(toneFilter.frequency.value).toBeLessThanOrEqual(385)
    } finally {
      engine.dispose(true)
    }
  })
})
