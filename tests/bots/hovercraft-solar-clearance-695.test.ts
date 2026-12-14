/**
 * Issue #695: Hovercrafts (and companion/following/holding bots) must keep clear of a stopped
 * Cyber Leviathan's 3x3 solar array deployment envelope and smoothly scoot out if already
 * parked inside it so `Cyber.solarDeploy()` is never blocked.
 */
import * as THREE from 'three/webgpu'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { Input, emptyInput } from '../../src/core/Input'
import { FIXED_DT, initPhysics } from '../../src/core/physics'
import { Mind, cyberSolarClearance, isSolarCapableCyber } from '../../src/bots/mind/Mind'
import { createPilot } from '../../src/bots/pilot'
import type { BotTerrain } from '../../src/bots/BotBrain'
import { CAMPFIRE_KEEP_OUT, CAMPFIRE_RADIUS } from '../../src/bots/play/SolarCampfire'
import { createVehicle } from '../../src/vehicles'
import type { Cyber } from '../../src/vehicles/cyber/Cyber'
import { CYBER_CONFIG } from '../../src/vehicles/cyber/params'
import { coverFrame, cyberSolarArray, cyberSolarDelay, solarReach } from '../../src/vehicles/cyber/solarTonneau'
import { testWorld } from './pilot/world'

beforeAll(async () => { await initPhysics() })

afterEach(() => {
  params.set(cyberSolarArray.def.id, cyberSolarArray.def.default)
  params.set(cyberSolarDelay.def.id, cyberSolarDelay.def.default)
})

describe('Hovercraft solar array clearance around Cyber Leviathan (#695)', () => {
  it('sets stand-off and campfire keep-out radii safely beyond Leviathan solar rays plus Hovercraft hull', () => {
    const cover = coverFrame(true)
    const span = solarReach(cover)
    const aftReachFromCenter = cover.z1 + span.aft + 0.3
    const sideReachFromCenter = cover.half1 + span.side + 0.3
    const hoverHalfLength = 3.0

    expect(cyberSolarClearance('hovercraft')).toBeGreaterThanOrEqual(aftReachFromCenter + hoverHalfLength + 2.5)
    expect(cyberSolarClearance('buggy')).toBeGreaterThanOrEqual(aftReachFromCenter + 2.5)
    expect(CAMPFIRE_KEEP_OUT).toBeGreaterThan(aftReachFromCenter + hoverHalfLength + 1.0)
    expect(CAMPFIRE_RADIUS).toBeGreaterThan(CAMPFIRE_KEEP_OUT + 1.5)
    expect(sideReachFromCenter).toBeLessThan(aftReachFromCenter)
  })

  it('Hovercraft following a Cyber Leviathan that stops stands off clearly and lets solarDeploy() succeed', () => {
    params.set(cyberSolarArray.def.id, 1)
    params.set(cyberSolarDelay.def.id, 0.2)

    const w = testWorld(() => 0, 800, 4)
    ;(w.game as unknown as { input: Input }).input = new Input(new EventTarget() as unknown as Window)
    const levi = createVehicle(w.game, w.terrain, 'cyber', new THREE.Vector3(0, 1.8, 0), 0, CYBER_CONFIG.leviathan) as Cyber
    const hover = createVehicle(w.game, w.terrain, 'hovercraft', new THREE.Vector3(4, 1.4, 24), 0)
    hover.isLocal = false
    hover.botDriven = true
    const terrain = w.terrain as unknown as BotTerrain
    const pilot = createPilot(hover, terrain)!
    const mind = new Mind(hover, terrain, pilot, { seed: 'hover-follow-695', others: () => [levi, hover] })

    try {
      expect(isSolarCapableCyber(levi)).toBe(true)
      expect(isSolarCapableCyber(hover)).toBe(false)

      // Settle both vehicles and give the Hovercraft an active 'follow' plan targeting the stopped Leviathan.
      for (let i = 0; i < 40; i++) {
        levi.fixedUpdate(FIXED_DT)
        hover.fixedUpdate(FIXED_DT)
        w.world.step()
        levi.postPhysics(FIXED_DT)
        hover.postPhysics(FIXED_DT)
        levi.update(FIXED_DT, 1)
        hover.update(FIXED_DT, 1)
      }
      mind.pursue(levi, 30, false)

      const input = emptyInput()
      let minDist = Infinity
      for (let i = 0; i < 600; i++) {
        mind.step(FIXED_DT, input)
        Object.assign(hover.input, input)
        hover.fixedUpdate(FIXED_DT)
        levi.fixedUpdate(FIXED_DT)
        w.world.step()
        levi.postPhysics(FIXED_DT)
        hover.postPhysics(FIXED_DT)
        levi.update(FIXED_DT, 1)
        hover.update(FIXED_DT, 1)

        const lp = levi.body.translation()
        const hp = hover.body.translation()
        minDist = Math.min(minDist, Math.hypot(hp.x - lp.x, hp.z - lp.z))
      }

      // Hovercraft drove in toward its stand-off slot, never intruded into the Leviathan's
      // aft/side solar ray reach (~9.6 m), and gave a wide berth even after follow timed out.
      expect(minDist).toBeGreaterThan(10.5)
      expect(minDist).toBeLessThan(22)
      // And Cyber Leviathan successfully deployed its solar array.
      expect(levi.solarDeploy(FIXED_DT)).toBe(true)
    } finally {
      hover.dispose()
      levi.dispose()
      w.world.free()
    }
  })

  it('Hovercraft parked right behind or beside a stopped Cyber Leviathan scoots clear so solarDeploy() unblocks', () => {
    params.set(cyberSolarArray.def.id, 1)
    params.set(cyberSolarDelay.def.id, 0.2)

    const w = testWorld(() => 0, 800, 4)
    ;(w.game as unknown as { input: Input }).input = new Input(new EventTarget() as unknown as Window)
    const levi = createVehicle(w.game, w.terrain, 'cyber', new THREE.Vector3(0, 1.8, 0), 0, CYBER_CONFIG.leviathan) as Cyber
    // Park the Hovercraft only 5.8 m directly behind the Leviathan's tailgate, blocking checkSides() aft rays!
    const hover = createVehicle(w.game, w.terrain, 'hovercraft', new THREE.Vector3(0, 1.4, 5.8), Math.PI * 0.4)
    hover.isLocal = false
    hover.botDriven = true
    const terrain = w.terrain as unknown as BotTerrain
    const pilot = createPilot(hover, terrain)!
    const mind = new Mind(hover, terrain, pilot, { seed: 'hover-scoot-695', others: () => [levi, hover] })

    try {
      // Settle both and confirm the parked Hovercraft genuinely blocks solar deployment initially.
      for (let i = 0; i < 40; i++) {
        levi.fixedUpdate(FIXED_DT)
        hover.fixedUpdate(FIXED_DT)
        w.world.step()
        levi.postPhysics(FIXED_DT)
        hover.postPhysics(FIXED_DT)
        levi.update(FIXED_DT, 1)
        hover.update(FIXED_DT, 1)
      }
      levi.parkedTime = 5
      expect(levi.solarDeploy(FIXED_DT)).toBe(false)

      // Put the bot in a 'hold' right where it sits: Mind must still yield clear of the Cyber's solar envelope.
      mind.hold({ x: 0, z: 5.8 }, 2, 15)
      const input = emptyInput()
      let deployed = false
      for (let i = 0; i < 600; i++) {
        mind.step(FIXED_DT, input)
        Object.assign(hover.input, input)
        hover.fixedUpdate(FIXED_DT)
        levi.fixedUpdate(FIXED_DT)
        w.world.step()
        levi.postPhysics(FIXED_DT)
        hover.postPhysics(FIXED_DT)
        levi.update(FIXED_DT, 1)
        hover.update(FIXED_DT, 1)
        const lpNow = levi.body.translation()
        const hpNow = hover.body.translation()
        const distNow = Math.hypot(hpNow.x - lpNow.x, hpNow.z - lpNow.z)
        if (distNow > 11.0 && levi.solarDeploy(FIXED_DT)) {
          deployed = true
          break
        }
      }

      const lp = levi.body.translation()
      const hp = hover.body.translation()
      expect(Math.hypot(hp.x - lp.x, hp.z - lp.z)).toBeGreaterThan(10.0)
      expect(deployed).toBe(true)
    } finally {
      hover.dispose()
      levi.dispose()
      w.world.free()
    }
  })
})
