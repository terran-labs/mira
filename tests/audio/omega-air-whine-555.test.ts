/**
 * Omega airborne unloaded motor spool & inverter harmonic whine invariants (#555).
 *
 * Bugs these catch:
 * 1. Airborne throttle or reverse failing to spool pitch, inverter shimmer, filter cutoff, and
 *    resonance (Q) up above airborne coasting / loaded ground drive.
 * 2. Frame-1 bump spikes when airSpool is still 0 during the ECU grace window.
 * 3. Touchdown failing to drop cleanly back to loaded ground pitch and resonance.
 * 4. NaN, Infinity, or runaway gain/frequency values reaching Web Audio AudioParams on extreme
 *    wheel speeds, spool values, or param sliders.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { GameAudio } from '../../src/audio'
import { OmegaVoice, omegaMix, type OmegaMotion } from '../../src/audio/omegaVoice'
import { engineVolume, omegaAirWhine, omegaBaseHz, omegaResonance, omegaShimmer, omegaSpanHz } from '../../src/audio/params'
import { FIXED_DT, GROUP_ALL, GROUP_TERRAIN, RAPIER, groups, initPhysics } from '../../src/core/physics'
import { emptyInput } from '../../src/core/Input'
import type { Game } from '../../src/core/Game'
import type { Terrain } from '../../src/world/Terrain'
import { Omega } from '../../src/vehicles/omega/Omega'

beforeAll(initPhysics)
afterEach(() => {
  for (const p of params.all()) params.set(p.def.id, p.def.default)
  engineVolume.value = engineVolume.def.default
  omegaBaseHz.value = omegaBaseHz.def.default
  omegaSpanHz.value = omegaSpanHz.def.default
  omegaResonance.value = omegaResonance.def.default
  omegaShimmer.value = omegaShimmer.def.default
  omegaAirWhine.value = omegaAirWhine.def.default
})

const motion = (over: Partial<OmegaMotion> = {}): OmegaMotion => ({
  speed: 14, throttle: 0, grounded: true, submerged: 0, roofOpen: 0, crab: 0,
  wheelSpeed: 0, airSpool: 0, ...over,
})

function fakeAudioContext() {
  const filters: { Q: { value: number }; frequency: { value: number } }[] = []
  const param = (value: number) => {
    const p = {
      value,
      setTargetAtTime(v: number, t: number, c: number) {
        if (![v, t, c].every(Number.isFinite)) throw new TypeError('non-finite')
        p.value = v
      },
      setValueAtTime(v: number, t: number) {
        if (![v, t].every(Number.isFinite)) throw new TypeError('non-finite')
      },
      linearRampToValueAtTime(v: number, t: number) {
        if (![v, t].every(Number.isFinite)) throw new TypeError('non-finite')
      },
      exponentialRampToValueAtTime(v: number, t: number) {
        if (!(v > 0) || !Number.isFinite(t)) throw new RangeError('not positive')
      },
      cancelScheduledValues() {},
    }
    return p
  }
  const node = (extra: object = {}) => {
    const n: Record<string, unknown> = {
      connect(to: object) { return to },
      disconnect() {},
      ...extra,
    }
    return n
  }
  const context = {
    currentTime: 0,
    createOscillator: () => node({ type: 'sine', frequency: param(440), detune: param(0), start() {}, stop() {} }),
    createGain: () => node({ gain: param(1) }),
    createBiquadFilter: () => {
      const f = { type: 'lowpass', frequency: param(350), Q: param(1) }
      filters.push(f)
      return node(f)
    },
  }
  return { context: context as unknown as BaseAudioContext, output: node() as unknown as AudioNode, filters }
}

describe('Omega airborne motor spool and inverter whine (#555)', () => {
  it('uses remote pedal load without inventing wheel rev pitch when spool is unavailable', () => {
    const remote = motion({ grounded: false, speed: 42, airSpool: undefined })
    const coast = omegaMix(remote, 0, true)
    const driving = omegaMix({ ...remote, throttle: 1 }, 0, true)
    expect(driving.hum).toBeGreaterThan(coast.hum)
    expect(driving.pitch).toBe(coast.pitch)
    expect(omegaMix({ ...remote, throttle: 1, airSpool: 0 }, 0, true)).toEqual(coast)
  })

  it('enables Omega airborne motor whine by default (1) and stays invariant when turned off (0)', () => {
    expect(omegaAirWhine.def.default).toBe(1)
    expect(omegaAirWhine.value).toBe(1)
    omegaAirWhine.value = 0
    const offAir = omegaMix(motion({ grounded: false, speed: 14, throttle: 1, wheelSpeed: 42, airSpool: 1 }), 0, true)
    const baseAir = omegaMix(motion({ grounded: false, speed: 14, throttle: 1, wheelSpeed: 0, airSpool: 0 }), 0, true)
    expect(offAir).toEqual(baseAir)
  })

  it('spools pitch, whinePitch, whine, humCutoff, humQ, and hum smoothly up on airborne throttle and reverse vs coasting', () => {
    omegaAirWhine.value = omegaAirWhine.def.default
    const coastAir = omegaMix(motion({ grounded: false, speed: 14, throttle: 0, wheelSpeed: 0, airSpool: 0 }), 0, true)
    const graceAir = omegaMix(motion({ grounded: false, speed: 14, throttle: 1, wheelSpeed: 42, airSpool: 0 }), 0, true)
    const midSpool = omegaMix(motion({ grounded: false, speed: 14, throttle: 1, wheelSpeed: 42, airSpool: 0.5 }), 0, true)
    const fullSpool = omegaMix(motion({ grounded: false, speed: 14, throttle: 1, wheelSpeed: 42, airSpool: 1 }), 0, true)
    const revSpool = omegaMix(motion({ grounded: false, speed: 14, throttle: -1, wheelSpeed: -42, airSpool: 1 }), 0, true)

    // Held input and wheel speed alone must leave the entire airborne motor mix coasting.
    expect(graceAir).toEqual(coastAir)

    const releasing = omegaMix(motion({ grounded: false, throttle: 0, wheelSpeed: 30, airSpool: 0.5 }), 0, true)
    expect(releasing.pitch).toBeGreaterThan(coastAir.pitch)
    expect(releasing.pitch).toBeLessThan(fullSpool.pitch)
    expect(releasing.whine).toBeGreaterThan(coastAir.whine)

    // Smooth monotonic spool-up from grace -> mid -> full.
    expect(midSpool.pitch).toBeGreaterThan(graceAir.pitch)
    expect(fullSpool.pitch).toBeGreaterThan(midSpool.pitch)
    expect(fullSpool.whinePitch).toBeGreaterThan(midSpool.whinePitch)
    expect(fullSpool.whine).toBeGreaterThan(graceAir.whine)
    expect(fullSpool.humCutoff).toBeGreaterThan(graceAir.humCutoff)
    expect(fullSpool.humCutoff).toBeLessThanOrEqual(720)
    expect(fullSpool.humQ).toBeGreaterThan(coastAir.humQ + 0.4)
    expect(fullSpool.humQ).toBeLessThanOrEqual(2.6)
    expect(fullSpool.whinePitch).toBeLessThanOrEqual(360)
    expect(fullSpool.hum).toBeGreaterThan(graceAir.hum)

    for (const speed of [42, 52]) {
      const fast = motion({ grounded: false, speed, topSpeed: 42, throttle: 1, wheelSpeed: 42, airSpool: 1 })
      const lagging = { ...fast, wheelSpeed: 21 }
      const fastCoast = { ...fast, throttle: 0, airSpool: 0 }
      expect(omegaMix(lagging, 0, true).pitch).toBeGreaterThan(omegaMix(fastCoast, 0, true).pitch)
      expect(omegaMix(fast, 0, true).pitch).toBeGreaterThan(omegaMix(lagging, 0, true).pitch)
    }
    const fast = motion({ grounded: false, speed: 42, wheelSpeed: 42, airSpool: 1 })
    for (const invalid of [NaN, Infinity, -Infinity]) {
      expect(omegaMix({ ...fast, airSpool: invalid }, 0, true)).toEqual(omegaMix({ ...fast, airSpool: 0 }, 0, true))
    }

    // Reverse airborne spools identically to forward airborne.
    expect(revSpool.pitch).toBeCloseTo(fullSpool.pitch, 6)
    expect(revSpool.whinePitch).toBeCloseTo(fullSpool.whinePitch, 6)
    expect(revSpool.humQ).toBeCloseTo(fullSpool.humQ, 6)
  })

  it('drops cleanly back to loaded ground drive pitch and resonance on touchdown', () => {
    omegaAirWhine.value = omegaAirWhine.def.default
    const airborne = omegaMix(motion({ grounded: false, speed: 14, throttle: 1, wheelSpeed: 42, airSpool: 1 }), 0, true)
    const touchdown = omegaMix(motion({ grounded: true, speed: 14, throttle: 1, wheelSpeed: 42, airSpool: 1 }), 0, true)
    const cleanGround = omegaMix(motion({ grounded: true, speed: 14, throttle: 1, wheelSpeed: 0, airSpool: 0 }), 0, true)

    expect(touchdown.pitch).toBeLessThan(airborne.pitch)
    expect(touchdown.whinePitch).toBeLessThan(airborne.whinePitch)
    expect(touchdown.humQ).toBeLessThan(airborne.humQ)
    // Grounded mix ignores stale wheelSpeed / airSpool completely.
    expect(touchdown).toEqual(cleanGround)
  })

  it('respects audio.omegaAirWhine = 0 cleanly and drives humFilter.Q live in OmegaVoice', () => {
    omegaAirWhine.value = omegaAirWhine.def.default
    const { context, output, filters } = fakeAudioContext()
    const voice = new OmegaVoice(context, output)
    // filters[0] is water lowpass, filters[1] is humFilter.
    const humFilter = filters[1]

    voice.update(motion({ grounded: false, speed: 14, throttle: 1, wheelSpeed: 42, airSpool: 1 }), 1 / 60, true, 1)
    expect(humFilter.Q.value).toBeGreaterThan(omegaResonance.value + 0.4)
    expect(humFilter.Q.value).toBeLessThanOrEqual(2.6)

    voice.update(motion({ grounded: true, speed: 14, throttle: 1, wheelSpeed: 0, airSpool: 0 }), 1 / 60, true, 1.1)
    expect(humFilter.Q.value).toBeCloseTo(omegaResonance.value, 6)

    omegaAirWhine.value = 0
    const offMix = omegaMix(motion({ grounded: false, speed: 14, throttle: 1, wheelSpeed: 42, airSpool: 1 }), 0, true)
    const baseAir = omegaMix(motion({ grounded: false, speed: 14, throttle: 1, wheelSpeed: 0, airSpool: 0 }), 0, true)
    expect(offMix).toEqual(baseAir)
    voice.dispose()
  })

  it('never produces NaN, Infinity, or gain/frequency spikes on zero or extreme wheel speeds, spool, or params', () => {
    omegaAirWhine.value = omegaAirWhine.def.default
    const { context, output } = fakeAudioContext()
    const voice = new OmegaVoice(context, output)
    const odd = [0, -1, -1e9, 1e9, Infinity, -Infinity, NaN]
    let now = 0
    for (const ws of odd) {
      for (const sp of odd) {
        const mix = omegaMix(motion({ grounded: false, speed: ws, throttle: sp, wheelSpeed: ws, airSpool: sp }), 0, true)
        expect(Object.values(mix).every(Number.isFinite)).toBe(true)
        expect(mix.pitch).toBeGreaterThan(0)
        expect(mix.pitch).toBeLessThanOrEqual(480)
        expect(mix.whinePitch).toBeGreaterThan(0)
        expect(mix.whinePitch).toBeLessThanOrEqual(2600)
        expect(mix.humQ).toBeGreaterThanOrEqual(0.5)
        expect(mix.humQ).toBeLessThanOrEqual(6)
        expect(mix.hum).toBeGreaterThanOrEqual(0)
        expect(mix.whine).toBeGreaterThanOrEqual(0)
        expect(() => voice.update(motion({ grounded: false, speed: ws, throttle: sp, wheelSpeed: ws, airSpool: sp }), 1 / 60, true, now += 0.02)).not.toThrow()
      }
    }
    ;(omegaAirWhine as { value: number }).value = NaN
    ;(omegaResonance as { value: number }).value = Infinity
    ;(omegaBaseHz as { value: number }).value = -50
    ;(omegaSpanHz as { value: number }).value = 1e9
    const extreme = omegaMix(motion({ grounded: false, speed: 10, throttle: 1, wheelSpeed: 1e6, airSpool: 10 }), 0, true)
    expect(Object.values(extreme).every(Number.isFinite)).toBe(true)
    expect(extreme.humQ).toBeLessThanOrEqual(6)
    voice.dispose()
  })

  it('live Omega spools after a retap, loses wheel rev pitch under brakes, and resets on touchdown', () => {
    omegaAirWhine.value = omegaAirWhine.def.default
    const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 })
    const scene = new THREE.Scene()
    const game = { world, scene, time: 0, camera: new THREE.PerspectiveCamera(), input: { state: emptyInput() } } as unknown as Game
    const floorBody = world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(0, -1, 0))
    world.createCollider(RAPIER.ColliderDesc.cuboid(200, 1, 200).setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)), floorBody)
    const terrain = {
      size: 512,
      heightAt: () => 0,
      normalAt: (_x: number, _z: number, out: THREE.Vector3) => out.set(0, 1, 0),
      liquidHeightAt: () => -Infinity,
      liquidKindAt: () => 'none' as const,
    } as unknown as Terrain

    const truck = new Omega(game, terrain, new THREE.Vector3(0, 1.5, 0), 0, 0)
    truck.isLocal = false
    const step = (n: number) => {
      for (let i = 0; i < n; i++) {
        truck.fixedUpdate(FIXED_DT)
        world.step()
        truck.postPhysics(FIXED_DT)
      }
    }
    // Settle on ground: airSpool and unloadedWheelSpeed are strictly 0.
    step(45)
    expect(truck.wheelsGrounded).toBeGreaterThan(0)
    expect(truck.airSpool).toBe(0)
    expect(truck.unloadedWheelSpeed).toBe(0)

    // Launch high into air with full throttle already held: the traction computer does not spin
    // the motors up for a throttle held from takeoff (#712), so there is no spool and no whine.
    truck.input.y = 1
    step(1)
    expect(truck.wheelsGrounded).toBeGreaterThan(0)
    truck.body.setTranslation({ x: 0, y: 60, z: 0 }, true)
    truck.body.setLinvel({ x: 0, y: 12, z: -10 }, true)
    step(8) // 0.133 s < 0.18 s grace
    expect(truck.wheelsGrounded).toBe(0)
    expect(truck.airSpool).toBe(0)
    step(30) // 0.633 s held from takeoff
    expect(truck.wheelsGrounded).toBe(0)
    expect(truck.airSpool).toBe(0)

    // Release and press again in the air: the drivetrain spools up cleanly and the whine comes in.
    truck.input.y = 0
    step(6)
    truck.input.y = 1
    step(30)
    expect(truck.wheelsGrounded).toBe(0)
    expect(truck.airSpool).toBeGreaterThan(0.8)
    expect(truck.unloadedWheelSpeed).toBeGreaterThan(20)

    // Feed live Omega readings into omegaMix: pitch & humQ spool noticeably higher than grounded.
    const airMix = omegaMix(motion({
      grounded: false, speed: 12, throttle: 1,
      wheelSpeed: truck.unloadedWheelSpeed, airSpool: truck.airSpool,
    }), 0, true)
    const groundMix = omegaMix(motion({ grounded: true, speed: 12, throttle: 1, wheelSpeed: 0, airSpool: 0 }), 0, true)
    expect(airMix.pitch).toBeGreaterThan(groundMix.pitch)
    expect(airMix.humQ).toBeGreaterThan(groundMix.humQ)

    // Braking can command the gyro. The actual audio input must still read a coasting motor.
    truck.input.brakes = true
    step(10)
    expect(truck.unloadedWheelSpeed).toBe(0)
    const audio = Object.create(GameAudio.prototype) as GameAudio
    const braked = audio['readVehicle'](truck, { speed: 0, throttle: 0, airborne: false })
    expect(braked.wheelSpeed).toBe(0)
    expect(braked.airSpool).toBe(0)
    const brakedAirMix = omegaMix(motion({
      grounded: false, speed: 12, throttle: braked.throttle,
      wheelSpeed: braked.wheelSpeed, airSpool: braked.airSpool,
    }), 0, true)
    expect(brakedAirMix).toEqual(omegaMix(motion({ grounded: false, speed: 12 }), 0, true))
    truck.input.brakes = false

    // Place back on ground: both reset cleanly to 0.
    truck.body.setTranslation({ x: 0, y: 1.2, z: 0 }, true)
    truck.body.setLinvel({ x: 0, y: -1, z: -10 }, true)
    step(15)
    expect(truck.wheelsGrounded).toBeGreaterThan(0)
    expect(truck.airSpool).toBe(0)
    expect(truck.unloadedWheelSpeed).toBe(0)
  })
})
