/**
 * Post-Wave-3 Cyber & Omega loadout lineup, Standard-only Cyber thrusters, lab-only Tracks,
 * and role tuning delta (#450, #451).
 */
import { beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { initPhysics } from '../../src/core/physics'
import { createVehicle } from '../../src/vehicles'
import { vehicleConfigs, sanitizeInGameConfig } from '../../src/vehicles/configs'
import { COLD_GAS } from '../../src/vehicles/accessories'
import { Cyber } from '../../src/vehicles/cyber/Cyber'
import { CYBER_CONFIG } from '../../src/vehicles/cyber/params'
import { Omega } from '../../src/vehicles/omega/Omega'
import { OMEGA_BUILDS, OMEGA_KIND } from '../../src/vehicles/omega/omegaChassis'
import { harness } from './harness'

beforeAll(initPhysics)

const makeCyber = (h: ReturnType<typeof harness>, config: number) =>
  createVehicle(h.game, h.terrain, 'cyber', new THREE.Vector3(0, 2, 0), 0, config) as Cyber

describe('Cyber & Omega unified loadouts, Standard-only thrusters, and lab-only Tracks (#450, #451)', () => {
  it('exposes identical live-play loadout names (Standard, Behemoth, Leviathan) on Cyber and Omega while keeping Tracks lab-only', () => {
    const cyberLive = vehicleConfigs('cyber').map(c => [c.id, c.name])
    const omegaLive = vehicleConfigs(OMEGA_KIND).map(c => [c.id, c.name])
    expect(cyberLive).toEqual([[0, 'Standard'], [1, 'Behemoth'], [3, 'Leviathan']])
    expect(omegaLive).toEqual([[0, 'Standard'], [1, 'Behemoth'], [3, 'Leviathan']])

    const cyberLab = vehicleConfigs('cyber', { includeLabOnly: true }).map(c => [c.id, c.name])
    const omegaLab = vehicleConfigs(OMEGA_KIND, { includeLabOnly: true }).map(c => [c.id, c.name])
    expect(cyberLab).toEqual([[0, 'Standard'], [1, 'Behemoth'], [2, 'Tracks'], [3, 'Leviathan']])
    expect(omegaLab).toEqual([[0, 'Standard'], [1, 'Behemoth'], [2, 'Tracks'], [3, 'Leviathan']])

    // Sanitizer blocks Tracks (id 2) in normal live play back to Standard (id 0).
    expect(sanitizeInGameConfig('cyber', 2)).toBe(0)
    expect(sanitizeInGameConfig(OMEGA_KIND, 2)).toBe(0)
    expect(sanitizeInGameConfig('cyber', 1)).toBe(1)
    expect(sanitizeInGameConfig('cyber', 3)).toBe(3)
  })

  it('enables cold-gas thrusters and the THRUSTERS HUD row strictly on Standard Cyber only', () => {
    const h = harness()
    try {
      const std = makeCyber(h, CYBER_CONFIG.standard)
      const beh = makeCyber(h, CYBER_CONFIG.knobby)
      const trk = makeCyber(h, CYBER_CONFIG.tracks)
      const lev = makeCyber(h, CYBER_CONFIG.leviathan)

      expect(std.hasThrusters).toBe(true)
      expect(COLD_GAS.shown?.(std)).toBe(true)

      expect(beh.hasThrusters).toBe(false)
      expect(COLD_GAS.shown?.(beh)).toBe(false)

      expect(trk.hasThrusters).toBe(false)
      expect(COLD_GAS.shown?.(trk)).toBe(false)
      // Cyber Tracks keeps Q/E crab-steer ownership even without thrusters.
      expect((trk as unknown as { ownsQE: boolean }).ownsQE).toBe(true)

      expect(lev.hasThrusters).toBe(false)
      expect(COLD_GAS.shown?.(lev)).toBe(false)

      std.dispose(); beh.dispose(); trk.dispose(); lev.dispose()
    } finally {
      h.world.free()
    }
  })

  it('orders Standard fastest/tightest, Behemoth stronger off-road grip, and Leviathan lower speed + wider turning diameter on both Omega and Cyber', () => {
    // Omega config specs directly encode speed, grip, and maxSteerDeg.
    const oStd = OMEGA_BUILDS.find(b => b.id === 0)!
    const oBeh = OMEGA_BUILDS.find(b => b.id === 1)!
    const oLev = OMEGA_BUILDS.find(b => b.id === 3)!
    expect(oStd.speed).toBeGreaterThan(oBeh.speed)
    expect(oStd.speed).toBeGreaterThan(oLev.speed)
    expect(oBeh.grip).toBeGreaterThan(oStd.grip)
    expect(oBeh.travel).toBeGreaterThan(oStd.travel)
    expect(oStd.maxSteerDeg ?? 35).toBeGreaterThan(oLev.maxSteerDeg ?? 35)
    expect(oStd.maxRearSteerDeg ?? 18).toBeGreaterThan(oLev.maxRearSteerDeg ?? 18)

    // Cyber config runtime properties: Standard fastest & tightest steer; Behemoth & Leviathan lower speed, Leviathan wider turning.
    const h = harness()
    try {
      const cStd = makeCyber(h, CYBER_CONFIG.standard)
      const cBeh = makeCyber(h, CYBER_CONFIG.knobby)
      const cLev = makeCyber(h, CYBER_CONFIG.leviathan)

      const stdSpeed = cStd.chassis.topSpeed!()
      const behSpeed = cBeh.chassis.topSpeed!()
      const levSpeed = cLev.chassis.topSpeed!()
      expect(stdSpeed).toBeGreaterThan(behSpeed)
      expect(stdSpeed).toBeGreaterThan(levSpeed)

      const stdGrip = cStd.chassis.gripScale ?? 1
      const behGrip = cBeh.chassis.gripScale ?? 1
      expect(behGrip).toBeGreaterThan(stdGrip)

      // Measure actual steady turning yaw rate on flat ground at moderate drive for Standard vs Leviathan on both Cyber and Omega.
      const measureYaw = (make: (hh: ReturnType<typeof harness>) => Cyber | Omega) => {
        const hh = harness()
        try {
          const v = make(hh)
          v.isLocal = false
          hh.step(v, 40)
          v.input.y = 0.7
          v.input.x = 1
          const yawOf = () => {
            const q = v.body.rotation()
            return Math.atan2(2 * (q.w * q.y + q.x * q.z), 1 - 2 * (q.y * q.y + q.x * q.x))
          }
          let totalYaw = 0
          let prev = yawOf()
          for (let i = 0; i < 150; i++) {
            hh.step(v, 1)
            const cur = yawOf()
            let d = cur - prev
            while (d > Math.PI) d -= Math.PI * 2
            while (d < -Math.PI) d += Math.PI * 2
            totalYaw += Math.abs(d)
            prev = cur
          }
          v.dispose()
          return totalYaw
        } finally {
          hh.world.free()
        }
      }

      const cyberStdTurn = measureYaw((hh) => makeCyber(hh, CYBER_CONFIG.standard))
      const cyberLevTurn = measureYaw((hh) => makeCyber(hh, CYBER_CONFIG.leviathan))
      expect(cyberStdTurn).toBeGreaterThan(0.3)
      expect(cyberLevTurn).toBeGreaterThan(0.2)
      expect(cyberStdTurn).toBeGreaterThan(cyberLevTurn)

      const omegaStdTurn = measureYaw((hh) => new Omega(hh.game, hh.terrain, new THREE.Vector3(0, 2, 0), 0, 0))
      const omegaLevTurn = measureYaw((hh) => new Omega(hh.game, hh.terrain, new THREE.Vector3(0, 2, 0), 0, 3))
      expect(omegaStdTurn).toBeGreaterThan(0.3)
      expect(omegaLevTurn).toBeGreaterThan(0.2)
      expect(omegaStdTurn).toBeGreaterThan(omegaLevTurn)

      cStd.dispose(); cBeh.dispose(); cLev.dispose()
    } finally {
      h.world.free()
    }
  })
})
