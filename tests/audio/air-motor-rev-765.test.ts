/**
 * Live physics + audio regression invariants for #765: motor revs when the driver
 * releases and reapplies throttle during a jump across every wheeled/tracked ground vehicle.
 *
 * Reproduces the exact sequence per vehicle with Rapier physics:
 *   ground drive -> launch airborne -> release throttle to coast -> reapply full throttle
 *   while still airborne -> release -> touchdown
 *
 * Asserts audible motor pitch (Hz), tone/hum gain, and roar/whine gain climb cleanly on
 * airborne reapplication across Buggy, Omega, Cyber Standard, Cyber Behemoth, and Tank,
 * while leaving grounded sound intact.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { GameAudio } from '../../src/audio'
import { gasVoice, motionMix, voiceProfile, type MotionAudio } from '../../src/audio/Engine'
import { omegaMix } from '../../src/audio/omegaVoice'
import {
  engineIdle,
  engineRange,
  engineVolume,
  omegaAirWhine,
  omegaBaseHz,
  omegaResonance,
  omegaShimmer,
  omegaSpanHz,
} from '../../src/audio/params'
import { FIXED_DT, GROUP_ALL, GROUP_TERRAIN, RAPIER, groups, initPhysics } from '../../src/core/physics'
import { emptyInput } from '../../src/core/Input'
import type { Game } from '../../src/core/Game'
import type { Terrain } from '../../src/world/Terrain'
import type { Vehicle } from '../../src/vehicles/Vehicle'
import { MiraBuggy } from '../../src/vehicles/MiraBuggy'
import { Omega } from '../../src/vehicles/omega/Omega'
import { Cyber } from '../../src/vehicles/cyber/Cyber'
import { Tank } from '../../src/vehicles/Tank'

beforeAll(initPhysics)
afterEach(() => {
  for (const p of params.all()) params.set(p.def.id, p.def.default)
  engineVolume.value = engineVolume.def.default
  engineIdle.value = engineIdle.def.default
  engineRange.value = engineRange.def.default
  omegaBaseHz.value = omegaBaseHz.def.default
  omegaSpanHz.value = omegaSpanHz.def.default
  omegaResonance.value = omegaResonance.def.default
  omegaShimmer.value = omegaShimmer.def.default
  omegaAirWhine.value = omegaAirWhine.def.default
})

interface AudioSample {
  grounded: number
  speed: number
  airSpool: number | null
  airDrive: number | null
  wheelSpeed: number
  thrusterLoad: number
  pitchHz: number
  toneGain: number
  roarGain: number
  cutoffHz: number
}

function makeWorld() {
  const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 })
  const scene = new THREE.Scene()
  const game = {
    world,
    scene,
    time: 0,
    camera: new THREE.PerspectiveCamera(),
    input: { state: emptyInput() },
  } as unknown as Game
  const floorBody = world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(0, -1, 0))
  world.createCollider(
    RAPIER.ColliderDesc.cuboid(500, 1, 500).setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)),
    floorBody,
  )
  const terrain = {
    size: 512,
    heightAt: () => 0,
    normalAt: (_x: number, _z: number, out: THREE.Vector3) => out.set(0, 1, 0),
    liquidHeightAt: () => -Infinity,
    liquidKindAt: () => 'none' as const,
  } as unknown as Terrain
  return { world, game, terrain }
}

function readSample(audio: GameAudio, v: Vehicle): AudioSample {
  const m: MotionAudio = { speed: 0, throttle: 0, airborne: false }
  audio['readVehicle'](v, m, true)
  if (v.kind === 'omega') {
    const om = omegaMix(
      {
        speed: m.speed,
        throttle: m.throttle,
        grounded: m.grounded ?? !m.airborne,
        submerged: 0,
        roofOpen: 0,
        crab: 0,
        topSpeed: m.topSpeed,
        wheelSpeed: m.wheelSpeed,
        airSpool: m.airSpool,
      },
      0,
      true,
    )
    return {
      grounded: v.wheelsGrounded,
      speed: +m.speed.toFixed(2),
      airSpool: m.airSpool !== undefined ? +m.airSpool.toFixed(3) : null,
      airDrive: m.airDrive !== undefined ? +m.airDrive.toFixed(2) : null,
      wheelSpeed: +(m.wheelSpeed ?? 0).toFixed(2),
      thrusterLoad: +(m.thrusterLoad ?? 0).toFixed(2),
      pitchHz: +om.pitch.toFixed(2),
      toneGain: +om.hum.toFixed(4),
      roarGain: +om.whine.toFixed(4),
      cutoffHz: +om.humCutoff.toFixed(1),
    }
  }
  const mix = motionMix(m)
  const prof = voiceProfile(m)
  return {
    grounded: v.wheelsGrounded,
    speed: +m.speed.toFixed(2),
    airSpool: m.airSpool !== undefined ? +m.airSpool.toFixed(3) : null,
    airDrive: m.airDrive !== undefined ? +m.airDrive.toFixed(2) : null,
    wheelSpeed: +(m.wheelSpeed ?? 0).toFixed(2),
    thrusterLoad: +(m.thrusterLoad ?? 0).toFixed(2),
    pitchHz: +prof.pitch.toFixed(2),
    toneGain: +(mix.engine * prof.tone).toFixed(4),
    roarGain: +(mix.engine * prof.roar).toFixed(4),
    cutoffHz: +prof.toneCutoff.toFixed(1),
  }
}

describe('#765 airborne throttle reapplication revs motor across all wheeled and tracked ground vehicles', () => {
  const specs: Array<{
    name: string
    speed: number
    usesWheelGyro: boolean
    immediateGainOnPress: boolean
    make: (game: Game, terrain: Terrain) => Vehicle
  }> = [
    {
      name: 'Buggy',
      speed: 45,
      usesWheelGyro: true,
      immediateGainOnPress: true,
      make: (g, t) => new MiraBuggy(g, t, new THREE.Vector3(0, 1.5, 0), 0),
    },
    {
      name: 'Omega',
      speed: 42,
      usesWheelGyro: true,
      immediateGainOnPress: false,
      make: (g, t) => new Omega(g, t, new THREE.Vector3(0, 1.5, 0), 0, 0),
    },
    {
      name: 'Cyber Standard',
      speed: 45,
      usesWheelGyro: false,
      immediateGainOnPress: true,
      make: (g, t) => new Cyber(g, t, new THREE.Vector3(0, 1.5, 0), 0, undefined, 0),
    },
    {
      name: 'Cyber Behemoth',
      speed: 40,
      usesWheelGyro: true,
      immediateGainOnPress: false,
      make: (g, t) => new Cyber(g, t, new THREE.Vector3(0, 1.5, 0), 0, undefined, 1),
    },
    {
      name: 'Tank',
      speed: 24,
      usesWheelGyro: false,
      immediateGainOnPress: true,
      make: (g, t) => new Tank(g, t, new THREE.Vector3(0, 1.5, 0), 0),
    },
  ]

  for (const spec of specs) {
    it(`${spec.name}: launch -> release mid-air -> reapply full throttle climbs pitch and gain cleanly`, () => {
      const { world, game, terrain } = makeWorld()
      const audio = Object.create(GameAudio.prototype) as GameAudio
      const v = spec.make(game, terrain)
      v.isLocal = true
      const step = (n: number) => {
        for (let i = 0; i < n; i++) {
          v.fixedUpdate(FIXED_DT)
          world.step()
          v.postPhysics(FIXED_DT)
        }
      }
      try {
        // 1. Settle on ground and accelerate to cruise speed with full throttle.
        step(45)
        game.input.state.y = 1
        v.body.setLinvel({ x: 0, y: 0, z: -spec.speed }, true)
        step(10)
        const ground = readSample(audio, v)
        expect(ground.grounded, `${spec.name} grounded before launch`).toBeGreaterThan(0)
        expect(ground.toneGain, `${spec.name} grounded tone audible`).toBeGreaterThan(0)

        // 2. Launch airborne while holding throttle continuously across the lip.
        v.body.setTranslation({ x: 0, y: 80, z: 0 }, true)
        v.body.setLinvel({ x: 0, y: 18, z: -spec.speed }, true)
        step(25) // ~0.42 s airborne with throttle still held from takeoff
        const heldAir = readSample(audio, v)
        expect(heldAir.grounded, `${spec.name} airborne after launch`).toBe(0)
        if (spec.usesWheelGyro) {
          // Wheel-gyro vehicles hold coasting motor when takeoff throttle stays unchanged (#712).
          expect(heldAir.airSpool, `${spec.name} held launch keeps airSpool at 0`).toBe(0)
        }

        // 3. Release throttle in mid-air to coast.
        game.input.state.y = 0
        step(20) // ~0.33 s coasting
        const coastAir = readSample(audio, v)
        expect(coastAir.grounded, `${spec.name} still airborne while coasting`).toBe(0)

        // 4. Reapply full throttle in mid-air (gyroscopic pitch stabilization).
        game.input.state.y = 1
        step(2) // ~33 ms immediate response
        const reapply33ms = readSample(audio, v)
        step(7) // ~150 ms short correction
        const reapply150ms = readSample(audio, v)
        step(18) // ~450 ms full spool
        const reapply450ms = readSample(audio, v)

        expect(reapply450ms.grounded, `${spec.name} still airborne after reapplication`).toBe(0)
        if (spec.immediateGainOnPress) {
          expect(reapply33ms.toneGain, `${spec.name} immediate tone jump at 33 ms`).toBeGreaterThan(coastAir.toneGain)
          expect(reapply33ms.roarGain, `${spec.name} immediate roar jump at 33 ms`).toBeGreaterThan(coastAir.roarGain)
        }
        expect(reapply150ms.toneGain, `${spec.name} tone climbs by 150 ms`).toBeGreaterThan(coastAir.toneGain)
        expect(reapply450ms.pitchHz, `${spec.name} pitch climbs above coast`).toBeGreaterThan(coastAir.pitchHz)
        expect(reapply450ms.toneGain, `${spec.name} tone gain climbs above coast`).toBeGreaterThan(coastAir.toneGain)
        expect(reapply450ms.roarGain, `${spec.name} roar/whine gain climbs above coast`).toBeGreaterThan(coastAir.roarGain)
        expect(reapply450ms.cutoffHz, `${spec.name} filter opens above coast`).toBeGreaterThan(coastAir.cutoffHz)

        // 5. Release again mid-air: motor winds back down.
        game.input.state.y = 0
        step(30)
        const afterRelease = readSample(audio, v)
        expect(afterRelease.toneGain, `${spec.name} drops back after release`).toBeLessThan(reapply450ms.toneGain)
        expect(afterRelease.pitchHz, `${spec.name} pitch drops back after release`).toBeLessThan(reapply450ms.pitchHz)

        // 6. Touchdown restores grounded motor state cleanly (level hull after airborne gyro pitch).
        game.input.state.y = 1
        v.body.setRotation({ x: 0, y: 0, z: 0, w: 1 }, true)
        v.body.setAngvel({ x: 0, y: 0, z: 0 }, true)
        v.body.setTranslation({ x: 0, y: 1.4, z: 0 }, true)
        v.body.setLinvel({ x: 0, y: -1, z: -spec.speed }, true)
        step(25)
        const landed = readSample(audio, v)
        expect(landed.grounded, `${spec.name} grounded on touchdown`).toBeGreaterThan(0)
        if (spec.usesWheelGyro) {
          expect(landed.airSpool, `${spec.name} airSpool resets on touchdown`).toBe(0)
        }
      } finally {
        v.dispose()
      }
    })
  }
})

it('places cold-gas puffs on the firing side and keeps main bells lower than attitude jets', () => {
  const idle = { belly: 0, boost: 0, retro: 0, yaw: 0, roll: 0, pitch: 0 }
  for (const side of [-1, 1]) {
    const roll = gasVoice({ ...idle, roll: side }, 0.45)
    expect(roll.pan * side).toBeGreaterThan(0)
    expect(gasVoice({ ...idle, yaw: side }, 0.45).pan * side).toBeLessThan(0)
    expect(roll.hz).toBeGreaterThan(gasVoice({ ...idle, belly: 1 }, 1).hz)
  }
  expect(gasVoice({ ...idle, retro: 1 }, 1).hz).toBeGreaterThan(gasVoice({ ...idle, boost: 1 }, 1).hz)
})
