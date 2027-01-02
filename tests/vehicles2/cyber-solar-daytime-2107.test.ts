/**
 * Issue #2107: Solar panels should only auto-deploy during the daytime.
 * Verifies live sun elevation publishing, daytime/nighttime gating, sunset stow,
 * dawn deployment, horizon hysteresis without chatter, and SolarCampfire sync.
 */
import * as THREE from 'three/webgpu'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { params } from '../../shared/params'
import { BOT_ID_BASE } from '../../shared/protocol'
import { Input } from '../../src/core/Input'
import type { Game } from '../../src/core/Game'
import { FIXED_DT, initPhysics } from '../../src/core/physics'
import type { Terrain } from '../../src/world/Terrain'
import { createEnvironment } from '../../src/world/Environment'
import { solarElevation } from '../../src/world/headlightDaylight'
import { applyPlanet } from '../../src/world/planets'
import * as orbit from '../../src/world/sky/ephemeris'
import { createVehicle } from '../../src/vehicles'
import type { Cyber } from '../../src/vehicles/cyber/Cyber'
import { CYBER_CONFIG } from '../../src/vehicles/cyber/params'
import {
  SOLAR_DEPLOY_SUN_Y,
  SOLAR_STOW_SUN_Y,
  SolarTonneau,
  coverFrame,
  cyberSolarArray,
  cyberSolarDelay,
  cyberSolarUnfold,
  solarDaytime,
} from '../../src/vehicles/cyber/solarTonneau'
import { MiraBuggy } from '../../src/vehicles/MiraBuggy'
import { BotBrain } from '../../src/bots/BotBrain'
import { Mind } from '../../src/bots/mind/Mind'
import { createPilot } from '../../src/bots/pilot'
import { botsSolarCampfire } from '../../src/bots/params'
import { SolarCampfireDirector, isSolarLeviathan } from '../../src/bots/play/SolarCampfire'
import type { TowGear } from '../../src/bots/rescue/TowRescue'
import { harness } from './harness'
import { testWorld } from '../bots/pilot/world'

beforeAll(initPhysics)

afterEach(() => {
  for (const p of params.all()) params.set(p.def.id, p.def.default)
  vi.restoreAllMocks()
})

function makeLeviathan(sunY?: number) {
  params.set(cyberSolarArray.def.id, 1)
  params.set(cyberSolarDelay.def.id, 0.25)
  const h = harness()
  ;(h.game as unknown as { input: Input }).input = new Input(new EventTarget() as unknown as Window)
  if (sunY !== undefined) h.game.scene.userData.sunY = sunY
  const levi = createVehicle(
    h.game,
    h.terrain,
    'cyber',
    new THREE.Vector3(0, 1.8, 0),
    0,
    CYBER_CONFIG.leviathan,
  ) as Cyber
  const stepFrames = (frames: number) => {
    for (let i = 0; i < frames; i++) {
      levi.fixedUpdate(FIXED_DT)
      h.world.step()
      levi.postPhysics(FIXED_DT)
      levi.update(FIXED_DT, 1)
    }
  }
  const dispose = () => {
    levi.dispose()
    h.world.free()
  }
  return { h, levi, stepFrames, dispose }
}

describe('Solar daytime gate and scene elevation helper (#2107)', () => {
  it('enforces horizon hysteresis in solarDaytime and defaults to daytime when sunY is null', () => {
    expect(SOLAR_DEPLOY_SUN_Y).toBeGreaterThan(SOLAR_STOW_SUN_Y)
    expect(solarDaytime(null, false)).toBe(true)
    expect(solarDaytime(null, true)).toBe(true)
    expect(solarDaytime(Number.NaN, true)).toBe(false)
    expect(solarDaytime(Number.POSITIVE_INFINITY, false)).toBe(false)

    // Starting stowed: requires sunY >= SOLAR_DEPLOY_SUN_Y.
    expect(solarDaytime(-0.179, false)).toBe(false)
    expect(solarDaytime(0.0, false)).toBe(false)
    expect(solarDaytime(SOLAR_DEPLOY_SUN_Y - 0.005, false)).toBe(false)
    expect(solarDaytime(SOLAR_DEPLOY_SUN_Y, false)).toBe(true)
    expect(solarDaytime(0.25, false)).toBe(true)

    // Already deployed: holds through the hysteresis band until sunY <= SOLAR_STOW_SUN_Y.
    expect(solarDaytime(0.25, true)).toBe(true)
    expect(solarDaytime(SOLAR_DEPLOY_SUN_Y - 0.01, true)).toBe(true)
    expect(solarDaytime(0.001, true)).toBe(true)
    expect(solarDaytime(SOLAR_STOW_SUN_Y, true)).toBe(false)
    expect(solarDaytime(-0.179, true)).toBe(false)
  })

  it('reads live sunY from scene.userData, falls back to sky child sunDirection, and returns null when absent', () => {
    const bare = new THREE.Scene()
    expect(solarElevation(bare)).toBeNull()

    bare.userData.sunY = -0.179
    expect(solarElevation(bare)).toBeCloseTo(-0.179, 6)

    bare.userData.sunY = Number.NaN
    expect(solarElevation(bare)).toBeNull()

    const skyScene = new THREE.Scene()
    const fakeSky = new THREE.Object3D() as THREE.Object3D & { sunDirection: { value: THREE.Vector3 } }
    fakeSky.sunDirection = { value: new THREE.Vector3(0.8, 0.35, 0) }
    skyScene.add(fakeSky)
    expect(solarElevation(skyScene)).toBeCloseTo(0.35, 6)
  })

  it('publishes scene.userData.sunY from Environment.update and removes it on dispose', () => {
    const saved = params.snapshot('all')
    applyPlanet('swamp', 4)
    params.set('sky.lobbyCelestial', 1)
    const scene = new THREE.Scene()
    const game = { scene, camera: new THREE.PerspectiveCamera(), renderer: {}, worldDrawDue: () => false }
    const env = createEnvironment(game as unknown as Game, { size: 2048, heightAt: () => 0 } as unknown as Terrain)
    const orbitSpy = vi.spyOn(orbit, 'surfaceSky')
    vi.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000)
    try {
      for (const y of [0.42, 0.0, -0.179]) {
        orbitSpy.mockImplementation((_id, _time, _hour, _lat, _az, sun) => {
          sun.splice(0, 3, Math.sqrt(Math.max(0, 1 - y * y)), y, 0)
          return []
        })
        env.update!(1, 0)
        expect(env.sunDirection.y).toBeCloseTo(y, 6)
        expect(solarElevation(scene)).toBeCloseTo(y, 6)
      }
    } finally {
      env.dispose?.()
      params.applySnapshot(saved)
    }
    expect(scene.userData.sunY).toBeUndefined()
    expect(solarElevation(scene)).toBeNull()
  })
})

describe('Cyber Leviathan daytime-only solar auto-deploy (#2107)', () => {
  it('deploys when parked during daytime (sunY > 0.1) and stays stowed at night (sunY = -0.179)', () => {
    const day = makeLeviathan(0.35)
    const night = makeLeviathan(-0.179)
    try {
      day.stepFrames(60)
      night.stepFrames(90)

      expect(day.levi.solarActive).toBe(true)
      expect(isSolarLeviathan(day.levi)).toBe(true)

      expect(night.levi.solarActive).toBe(false)
      expect(night.levi.solarFold).toBe(0)
      expect(night.levi.parkedTime).toBe(0)
      expect(isSolarLeviathan(night.levi)).toBe(false)
    } finally {
      day.dispose()
      night.dispose()
    }
  })

  it('stows smoothly when the sun sets while deployed and unfolds cleanly when the sun rises while parked', () => {
    params.set(cyberSolarUnfold.def.id, 1.0)
    const { h, levi, stepFrames, dispose } = makeLeviathan(0.35)
    const mat = new THREE.MeshStandardMaterial()
    const tonneau = new SolarTonneau(coverFrame(true), 0, {
      frame: mat, cell: mat, tonneau: mat, liner: mat, strut: mat,
    })
    tonneau.setEnabled(true)

    try {
      // Settle and deploy during daytime.
      stepFrames(60)
      expect(levi.solarActive).toBe(true)
      for (let i = 0; i < 80; i++) tonneau.update(true, FIXED_DT)
      expect(tonneau.fold).toBe(1)

      // Sun dips into dusk hysteresis band (0.02): stays deployed.
      h.game.scene.userData.sunY = 0.02
      stepFrames(15)
      expect(levi.solarActive).toBe(true)

      // Sun reaches the horizon (0.0): solarActive drops immediately and tonneau folds smoothly to 0.
      h.game.scene.userData.sunY = 0.0
      levi.fixedUpdate(FIXED_DT)
      h.world.step()
      levi.postPhysics(FIXED_DT)
      levi.update(FIXED_DT, 1)
      expect(levi.solarActive).toBe(false)

      let prevFold = tonneau.fold
      let sawIntermediate = false
      for (let i = 0; i < 40; i++) {
        const deploy = levi.solarDeploy(FIXED_DT)
        expect(deploy).toBe(false)
        tonneau.update(deploy, FIXED_DT)
        expect(tonneau.fold).toBeLessThanOrEqual(prevFold)
        if (tonneau.fold > 0 && tonneau.fold < 1) sawIntermediate = true
        prevFold = tonneau.fold
      }
      expect(sawIntermediate).toBe(true)
      expect(tonneau.fold).toBe(0)

      // Nighttime (-0.179) and pre-threshold dawn (0.02): remains stowed while parked.
      for (const y of [-0.179, -0.02, 0.0, 0.02, 0.035]) {
        h.game.scene.userData.sunY = y
        stepFrames(30)
        expect(levi.solarActive, `sunY=${y}`).toBe(false)
      }

      // Dawn clears deploy threshold (0.04+): deploys cleanly while still parked.
      h.game.scene.userData.sunY = 0.05
      stepFrames(40)
      expect(levi.solarActive).toBe(true)
      for (let i = 0; i < 80; i++) tonneau.update(true, FIXED_DT)
      expect(tonneau.fold).toBe(1)
    } finally {
      tonneau.dispose()
      mat.dispose()
      dispose()
    }
  })

  it('prevents horizon chatter when sunY oscillates around 0 in both stowed and deployed states', () => {
    const { h, levi, stepFrames, dispose } = makeLeviathan(-0.02)
    try {
      // Settle on wheels while stowed.
      stepFrames(60)
      expect(levi.solarActive).toBe(false)

      // Oscillate around the horizon without reaching SOLAR_DEPLOY_SUN_Y: zero deployments.
      const stowedJitter = [-0.02, 0.0, 0.015, 0.03, -0.005, 0.035, 0.01, -0.01, 0.039]
      for (const y of stowedJitter) {
        h.game.scene.userData.sunY = y
        stepFrames(25)
        expect(levi.solarActive, `stowed jitter sunY=${y}`).toBe(false)
      }

      // Deploy cleanly in daytime, then oscillate inside (0, 0.04): zero stow/deploy chatter.
      h.game.scene.userData.sunY = 0.25
      stepFrames(45)
      expect(levi.solarActive).toBe(true)

      let transitions = 0
      let prev = levi.solarActive
      const duskJitter = [0.035, 0.01, 0.028, 0.005, 0.039, 0.002]
      for (const y of duskJitter) {
        h.game.scene.userData.sunY = y
        stepFrames(10)
        if (levi.solarActive !== prev) { transitions++; prev = levi.solarActive }
      }
      expect(transitions).toBe(0)
      expect(levi.solarActive).toBe(true)

      // Cross to 0.0 once, then bounce back up into (0, 0.04): exactly one stow transition and stays stowed.
      const crossAndBounce = [0.0, 0.02, 0.035, -0.01, 0.039, 0.01]
      for (const y of crossAndBounce) {
        h.game.scene.userData.sunY = y
        stepFrames(25)
        if (levi.solarActive !== prev) { transitions++; prev = levi.solarActive }
      }
      expect(transitions).toBe(1)
      expect(levi.solarActive).toBe(false)
    } finally {
      dispose()
    }
  })

  it('keeps SolarCampfire inactive at night and releases all charging tethers on sunset', () => {
    params.set(cyberSolarArray.def.id, 1)
    params.set(cyberSolarDelay.def.id, 0.2)
    params.set(botsSolarCampfire.def.id, true)

    const w = testWorld(() => 0, 800, 4)
    ;(w.game as unknown as { input: Input }).input = new Input(new EventTarget() as unknown as Window)
    w.game.scene.userData.sunY = -0.179

    const levi = createVehicle(w.game, w.terrain, 'cyber', new THREE.Vector3(0, 1.8, 0), 0, CYBER_CONFIG.leviathan) as Cyber
    levi.id = 'human-1'
    levi.isLocal = true

    const botVehicle = new MiraBuggy(w.game, w.terrain, new THREE.Vector3(16, 1.2, -10), 0)
    botVehicle.id = `bot-${BOT_ID_BASE}`
    const brain = new BotBrain(w.game, w.terrain, botVehicle, levi, 0)
    brain.mind = new Mind(botVehicle, w.terrain, createPilot(botVehicle, w.terrain)!, { seed: 'daytime-campfire-2107' })

    const attached = new Set<number>()
    let now = 0
    const director = new SolarCampfireDirector(
      {
        now: () => now,
        explore: () => true,
        hosts: () => [{ id: 1, name: 'Sam', vehicle: levi }],
        bots: () => [{ id: BOT_ID_BASE, brain, vehicle: botVehicle }],
        terrain: w.terrain,
        gear: (botId): TowGear => ({
          fire: () => { attached.add(botId) },
          reel: () => {},
          hold: () => {},
          slack: () => {},
          release: () => { attached.delete(botId) },
          attachedTo: (target) => target === levi && attached.has(botId),
          flying: () => false,
        }),
        rescuing: () => false,
        distance: (a, b) => {
          const pa = a.body.translation()
          const pb = b.body.translation()
          return Math.hypot(pa.x - pb.x, pa.z - pb.z)
        },
        sayEvent: () => true,
      },
      { seed: 'solar-daytime-2107' },
    )

    const step = (frames: number) => {
      for (let i = 0; i < frames; i++) {
        now += FIXED_DT
        if (i % 30 === 0) director.update()
        levi.fixedUpdate(FIXED_DT)
        brain.fixedUpdate(FIXED_DT)
        botVehicle.fixedUpdate(FIXED_DT)
        w.world.step()
        levi.postPhysics(FIXED_DT)
        levi.update(FIXED_DT, 1)
        botVehicle.postPhysics(FIXED_DT)
      }
      director.update()
    }

    try {
      // Nighttime (-0.179): Leviathan stays stowed and SolarCampfire never starts.
      step(120)
      expect(levi.solarActive).toBe(false)
      expect(director.current).toBeNull()
      expect(attached.size).toBe(0)

      // Daytime (0.4): Leviathan deploys and SolarCampfire hooks the bot's slack tether.
      w.game.scene.userData.sunY = 0.4
      step(Math.round(18 / FIXED_DT))
      expect(levi.solarActive).toBe(true)
      expect(director.current).not.toBeNull()
      expect(attached.has(BOT_ID_BASE)).toBe(true)

      // Sunset (0.0): Leviathan stows, solarActive drops, and SolarCampfire releases the tether immediately.
      w.game.scene.userData.sunY = 0.0
      step(5)
      expect(levi.solarActive).toBe(false)
      expect(director.current).toBeNull()
      expect(attached.size).toBe(0)
      expect(brain.directive).toBeNull()
    } finally {
      director.dispose()
      brain.dispose()
      botVehicle.dispose()
      levi.dispose()
      w.free()
    }
  })
})
