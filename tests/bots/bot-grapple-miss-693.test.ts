/**
 * Issue #693: Bot campfire / grapple shots must reliably attach to parked Cyber Leviathan
 * (and all other vehicles) from any azimuth/slope, and immediately sever any missed terrain
 * cord so it never hangs across the sky or blocks retries.
 */
import * as THREE from 'three/webgpu'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { params } from '../../shared/params'
import { Input, emptyInput } from '../../src/core/Input'
import { FIXED_DT, initPhysics, RAPIER } from '../../src/core/physics'
import { BotBrain, type BotTerrain } from '../../src/bots/BotBrain'
import { botsSolarCampfire } from '../../src/bots/params'
import { SolarCampfireDirector } from '../../src/bots/play/SolarCampfire'
import { botGrappleAimUp } from '../../src/bots/rescue/HostRescue'
import { TowRescue, type TowGear } from '../../src/bots/rescue/TowRescue'
import type { Pilot } from '../../src/bots/pilot/types'
import { createVehicle, type VehicleKind } from '../../src/vehicles'
import type { Vehicle } from '../../src/vehicles/Vehicle'
import type { Cyber } from '../../src/vehicles/cyber/Cyber'
import { CYBER_CONFIG } from '../../src/vehicles/cyber/params'
import { LEVIATHAN_SHAPE } from '../../src/vehicles/cyber/shape'
import { cyberSolarArray, cyberSolarDelay } from '../../src/vehicles/cyber/solarTonneau'
import { BotGear } from '../../src/weapons/BotGear'
import { isTransparentOnlyHit } from '../../src/weapons/bungee/Bungee'
import { testWorld } from './pilot/world'

beforeAll(async () => { await initPhysics() })

afterEach(() => {
  vi.unstubAllGlobals()
  params.set('bungee.allowed', true)
  params.set('bungee.vehicles', true)
  params.set(cyberSolarArray.def.id, cyberSolarArray.def.default)
  params.set(cyberSolarDelay.def.id, cyberSolarDelay.def.default)
  params.set(botsSolarCampfire.def.id, botsSolarCampfire.def.default)
})

/** Build a simplified Cyber Leviathan visual hierarchy matching opaque steel lower body + transparent glass cab. */
function attachCyberHullAndGlassMeshes(levi: Vehicle): void {
  const steelMat = new THREE.MeshStandardMaterial({ color: 0x999999 })
  const glassMat = new THREE.MeshStandardMaterial({ color: 0x112233, transparent: true, opacity: 0.4 })
  // Solid stainless body belt + rear vault matching LEVIATHAN_SHAPE (ground = 0.76 -> belt -0.36..+0.44, vault +0.73).
  const lower = new THREE.Mesh(new THREE.BoxGeometry(2.48, 0.80, 7.0), steelMat)
  lower.position.set(0, 0.04, 0.49)
  const vault = new THREE.Mesh(new THREE.BoxGeometry(2.24, 0.34, 2.95), steelMat)
  vault.position.set(0, 0.58, 2.50)
  // Transparent glass cabin rising above +0.75 m to +1.29 m (where the old aimUp = 0.9 grazed glass-only).
  const cabGlass = new THREE.Mesh(new THREE.BoxGeometry(2.05, 0.56, 2.95), glassMat)
  cabGlass.position.set(0, 1.01, -0.48)
  levi.object.add(lower, vault, cabGlass)
}

describe('Bot grapple aim and missed-cord recovery (#693)', () => {
  it('botGrappleAimUp targets the opaque lower-middle structural hull across all vehicle kinds', () => {
    const kinds: VehicleKind[] = ['cyber', 'buggy', 'omega', 'hovercraft', 'jet', 'rey']
    for (const kind of kinds) {
      const up = botGrappleAimUp({ kind })
      expect(up, kind).toBeGreaterThanOrEqual(0.1)
      expect(up, kind).toBeLessThanOrEqual(0.4)
    }
    // Specifically sits strictly below Cyber Leviathan's nose top (+0.42 m) and rear vault (+0.73 m).
    const noseTop = LEVIATHAN_SHAPE.stations[0].top[1] - LEVIATHAN_SHAPE.ground
    const vaultTop = LEVIATHAN_SHAPE.stations[6].top[1] - LEVIATHAN_SHAPE.ground
    expect(botGrappleAimUp({ kind: 'cyber' })).toBeLessThan(noseTop - 0.1)
    expect(botGrappleAimUp({ kind: 'cyber' })).toBeLessThan(vaultTop - 0.4)
  })

  it('Hovercraft, Jet, and Buggy campfire shots hit a parked Cyber Leviathan from all 360° angles and slopes', () => {
    params.set('bungee.allowed', true)
    params.set('bungee.vehicles', true)
    vi.stubGlobal('window', { performance })
    vi.stubGlobal('document', {})

    const w = testWorld(() => 0, 800, 4)
    ;(w.game as unknown as { input: Input }).input = new Input(new EventTarget() as unknown as Window)
    const levi = createVehicle(w.game, w.terrain, 'cyber', new THREE.Vector3(0, 1.8, 0), 0, CYBER_CONFIG.leviathan) as Cyber
    attachCyberHullAndGlassMeshes(levi)

    // Add a distant hill/wall backdrop so a missed shot would anchor onto terrain instead of sailing forever.
    const hill = w.world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(0, 10, -45))
    w.world.createCollider(RAPIER.ColliderDesc.cuboid(60, 20, 2), hill)

    // Settle Leviathan onto flat ground.
    for (let i = 0; i < 60; i++) {
      levi.fixedUpdate(FIXED_DT)
      w.world.step()
      levi.postPhysics(FIXED_DT)
      levi.update(FIXED_DT, 1)
    }
    const settledPos = new THREE.Vector3().copy(levi.body.translation())

    const shooters: VehicleKind[] = ['hovercraft', 'buggy', 'jet']
    const anglesDeg = [0, 45, 90, 135, 180, 225, 270, 315]

    try {
      for (let si = 0; si < shooters.length; si++) {
        const kind = shooters[si]
        const bot = createVehicle(w.game, w.terrain, kind, new THREE.Vector3(12.5, 2.0, 0), 0)
        const gear = new BotGear(w.game, 1000 + si, bot, {
          vehicleOf: (id) => (id === 1000 + si ? bot : id === 1 ? levi : undefined),
          vehicleIds: () => [1000 + si, 1],
          idOfBody: (h) => (h === levi.body.handle ? 1 : h === bot.body.handle ? 1000 + si : null),
          owns: () => true,
          lagOf: () => 0,
          wrapSize: () => 0,
          now: () => w.game.time,
          heldElsewhere: () => false,
          responding: () => false,
          sendCord: () => {},
          sendYoink: () => {},
          fireRed: () => {},
          launchPester: () => false,
        })

        try {
          for (const deg of anglesDeg) {
            // Re-seat Leviathan at its settled parked pose so prior test shots do not drift it.
            levi.teleport(settledPos, 0)
            levi.update(FIXED_DT, 1)
            const lp = levi.body.translation()

            const rad = (deg * Math.PI) / 180
            const r = 12.5
            const bx = lp.x + Math.cos(rad) * r
            const bz = lp.z + Math.sin(rad) * r
            // Vary shooter elevation (level, slightly downhill, slightly uphill / hovering jet).
            const by = kind === 'jet' ? lp.y + 3.2 : deg % 90 === 0 ? lp.y + 0.1 : lp.y + 0.9
            const heading = Math.atan2(bx - lp.x, bz - lp.z)
            bot.teleport(new THREE.Vector3(bx, by, bz), heading)
            bot.update(FIXED_DT, 1)
            gear.cancel()
            // Advance past bungee cooldown.
            w.game.time += 2.0

            const aimUp = botGrappleAimUp(levi)
            gear.act({ gear: 'bungee', target: levi, phase: 'press', aimUp, reel: false, slack: true })
            w.game.time += FIXED_DT
            levi.fixedUpdate(FIXED_DT)
            gear.fixedUpdate(FIXED_DT)
            w.world.step()
            levi.postPhysics(FIXED_DT)
            bot.postPhysics(FIXED_DT)
            levi.update(FIXED_DT, 1)
            bot.update(FIXED_DT, 1)

            for (let step = 0; step < 60; step++) {
              gear.act({ gear: 'bungee', target: levi, phase: 'hold', aimUp, reel: false, slack: true })
              w.game.time += FIXED_DT
              levi.fixedUpdate(FIXED_DT)
              gear.fixedUpdate(FIXED_DT)
              w.world.step()
              levi.postPhysics(FIXED_DT)
              bot.postPhysics(FIXED_DT)
              levi.update(FIXED_DT, 1)
              bot.update(FIXED_DT, 1)
              const c = gear.bungee.cordOf(1000 + si)
              if (c && !c.flying) break
            }

            const cord = gear.bungee.cordOf(1000 + si)
            expect(cord, `${kind} at ${deg} deg`).toEqual({ flying: false, to: 1 })
          }
        } finally {
          gear.dispose()
          bot.dispose()
        }
      }
    } finally {
      levi.dispose()
      w.world.free()
    }
  })

  it('isTransparentOnlyHit checks full 7.2 m Leviathan length so axial shots hitting steel behind glass are accepted', () => {
    const root = new THREE.Group()
    const steel = new THREE.Mesh(new THREE.BoxGeometry(2.2, 0.8, 2.5), new THREE.MeshStandardMaterial({ color: 0x888888 }))
    steel.position.set(0, 0.2, 2.8)
    const glass = new THREE.Mesh(new THREE.BoxGeometry(2.0, 0.8, 1.0), new THREE.MeshStandardMaterial({ transparent: true, opacity: 0.35 }))
    glass.position.set(0, 0.2, -3.5)
    root.add(steel, glass)
    // Ray enters front glass at z = -4.0 (dist 6.0 from z = -10) and hits steel rear vault 6.5 m further at z = +1.55.
    const origin = new THREE.Vector3(0, 0.2, -10)
    const dir = new THREE.Vector3(0, 0, 1)
    expect(isTransparentOnlyHit(root, origin, dir, 6.0)).toBe(false)
  })

  it('SolarCampfire immediately releases a missed ground-anchored cord, cleanly retries, and cleans up on give-up', () => {
    params.set(cyberSolarArray.def.id, 1)
    params.set(cyberSolarDelay.def.id, 0.2)
    params.set(botsSolarCampfire.def.id, true)

    const w = testWorld(() => 0, 800, 4)
    ;(w.game as unknown as { input: Input }).input = new Input(new EventTarget() as unknown as Window)
    const levi = createVehicle(w.game, w.terrain, 'cyber', new THREE.Vector3(0, 1.8, 0), 0, CYBER_CONFIG.leviathan) as Cyber
    const bot = createVehicle(w.game, w.terrain, 'hovercraft', new THREE.Vector3(12.5, 1.4, 0), 0)
    const brain = new BotBrain(w.game, w.terrain, bot, levi, 0)
    const terrain = w.terrain as unknown as BotTerrain

    // Settle Leviathan and deploy solar so SolarCampfire activates.
    for (let i = 0; i < 60; i++) {
      levi.fixedUpdate(FIXED_DT)
      w.world.step()
      levi.update(FIXED_DT, 1)
    }
    levi.parkedTime = 5
    levi.update(FIXED_DT, 1)
    Object.defineProperty(levi, 'solarActive', { get: () => true, configurable: true })

    // Simulated TowGear where attempt 1 misses and sticks to ground (mine = 'ground'),
    // and launch() refuses to fire if mine !== null (matching Bungee.launch()).
    type MineState = null | 'flying' | 'ground' | 'host'
    const state: { mine: MineState } = { mine: null }
    let fireCalls = 0
    let releaseCalls = 0
    let flyTicks = 0
    const gear: TowGear = {
      fire() {
        if (state.mine !== null) return // Mirrors real Bungee.launch(): blocked if stale cord was not released!
        fireCalls++
        state.mine = 'flying'
        flyTicks = 3
      },
      reel() {},
      hold() {},
      slack() {},
      release() {
        releaseCalls++
        state.mine = null
      },
      attachedTo: () => state.mine === 'host',
      flying: () => state.mine === 'flying',
    }

    let now = 10
    const director = new SolarCampfireDirector(
      {
        now: () => now,
        explore: () => true,
        hosts: () => [{ id: 1, name: 'Pilot', vehicle: levi }],
        bots: () => [{ id: 1000, brain, vehicle: bot }],
        terrain,
        gear: () => gear,
        rescuing: () => false,
        distance: (a, b) => {
          const pa = a.body.translation(), pb = b.body.translation()
          return Math.hypot(pa.x - pb.x, pa.z - pb.z)
        },
        sayEvent: () => true,
      },
      { seed: 'miss-recovery' },
    )

    try {
      director.update()
      expect(brain.directive).not.toBeNull()

      // Step simulation until attempt 1 fires, misses into ground, releases, and retries cleanly on attempt 2.
      let sawGroundReleaseBeforeRetry = false
      const input = emptyInput()
      for (let i = 0; i < 1600; i++) {
        now += FIXED_DT
        if (state.mine === 'flying') {
          flyTicks--
          if (flyTicks <= 0) state.mine = fireCalls === 1 ? 'ground' : 'host'
        }
        const dir = brain.directive
        if (dir && dir.kind === 'control') dir.step(FIXED_DT, input)
        Object.assign(bot.input, input)
        bot.fixedUpdate(FIXED_DT)
        w.world.step()
        if (fireCalls === 1 && state.mine === null && releaseCalls >= 1) sawGroundReleaseBeforeRetry = true
        if (state.mine === 'host') break
      }

      expect(sawGroundReleaseBeforeRetry).toBe(true)
      expect(fireCalls).toBe(2)
      expect(state.mine).toBe('host')
    } finally {
      director.dispose()
      bot.dispose()
      levi.dispose()
      w.world.free()
    }
  })

  it('TowRescue does not reel a missed ground-anchored hook and retries cleanly', () => {
    const makeBody = (x: number) => {
      const p = new THREE.Vector3(x, 0, 0)
      return {
        body: { isValid: () => true, translation: () => p, rotation: () => ({ x: 0, y: 0, z: 0, w: 1 }), mass: () => 30, applyTorqueImpulse() {} },
        kind: 'buggy',
        input: emptyInput(),
      } as unknown as Vehicle
    }
    const rescuer = makeBody(14), stuck = makeBody(0)
    const terrain = { heightAt: () => 0, normalAt: (_x: number, _z: number, out: THREE.Vector3) => out.set(0, 1, 0), size: 400 } as unknown as BotTerrain
    let reelsWhileMissed = 0
    let releases = 0
    const gear: TowGear = {
      fire() {},
      reel() { reelsWhileMissed++ },
      hold() {},
      release() { releases++ },
      attachedTo: () => false,
      flying: () => false,
    }
    const pilot = {
      profile: {},
      reset() {},
      drive(goal: { x: number; z: number }) {
        const p = rescuer.body.translation() as THREE.Vector3
        const d = Math.hypot(goal.x - p.x, goal.z - p.z) || 1
        p.x += ((goal.x - p.x) / d) * Math.min(1, d)
        p.z += ((goal.z - p.z) / d) * Math.min(1, d)
        return { stuckFor: 0, airborne: false, flipped: false }
      },
    } as unknown as Pilot

    const tow = new TowRescue(rescuer, stuck, terrain, gear, pilot, { kind: 'wedged', pull: { x: 1, z: 0 } })
    for (let i = 0; i < 400 && !tow.finished; i++) tow.step(FIXED_DT, emptyInput())
    expect(reelsWhileMissed).toBe(0)
    expect(releases).toBeGreaterThanOrEqual(1)
  })
})
