import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../../shared/params'
import { FIXED_DT, initPhysics } from '../../../src/core/physics'
import { Jet } from '../../../src/vehicles/Jet'
import { MiraBuggy } from '../../../src/vehicles/MiraBuggy'
import { Mind } from '../../../src/bots/mind/Mind'
import { createJetPilot } from '../../../src/bots/pilot/jet'
import type { DriveGoal } from '../../../src/bots/pilot/types'
import { ridge, surfaceOf, testWorld } from './world'

beforeAll(initPhysics)

afterEach(() => {
  for (const p of params.all()) params.set(p.def.id, p.def.default)
})

describe('bot jet winged flight, tactical passes and formation', () => {
  it('sustains winged flight over steep ridges with 3-ray cliff clearance', () => {
    const w = testWorld(ridge(-260, 48, 45), 2000, 6)
    const jet = new Jet(w.game, w.terrain, new THREE.Vector3(0, 2.2, 0), 0)
    jet.isLocal = false
    const pilot = createJetPilot(jet, w.terrain)
    const goal: DriveGoal = { x: 0, z: -700, speed: 44, altitude: 34, special: true, keepWings: true }
    let wingedTime = 0
    let minClear = Infinity
    let minUpY = 1
    try {
      const steps = Math.round(20 / FIXED_DT)
      for (let i = 0; i < steps; i++) {
        w.step(jet, pilot, goal)
        if (jet.input.special) wingedTime += FIXED_DT
        const p = jet.body.translation()
        minClear = Math.min(minClear, p.y - surfaceOf(w.terrain, p.x, p.z))
        const upY = new THREE.Vector3(0, 1, 0).applyQuaternion(jet.body.rotation()).y
        minUpY = Math.min(minUpY, upY)
      }
      expect(wingedTime).toBeGreaterThan(4)
      expect(minClear).toBeGreaterThan(2)
      expect(minUpY).toBeGreaterThan(0.25)
      expect(jet.body.translation().z).toBeLessThan(-400)
    } finally {
      jet.dispose()
      w.free()
    }
  }, 30_000)

  it('holds left/right wingtip formation without mid-air collisions', () => {
    const w = testWorld(() => 0, 2400, 12)
    const leader = new Jet(w.game, w.terrain, new THREE.Vector3(0, 45, 0), 0)
    leader.isLocal = false
    leader.body.setLinvel({ x: 0, y: 0, z: -44 }, true)
    const leaderPilot = createJetPilot(leader, w.terrain)

    const wingR = new Jet(w.game, w.terrain, new THREE.Vector3(24, 43, 20), 0)
    const wingL = new Jet(w.game, w.terrain, new THREE.Vector3(-24, 43, 20), 0)
    wingR.isLocal = wingL.isLocal = false
    wingR.body.setLinvel({ x: 0, y: 0, z: -38 }, true)
    wingL.body.setLinvel({ x: 0, y: 0, z: -38 }, true)

    const mindR = new Mind(wingR, w.terrain, createJetPilot(wingR, w.terrain)!, { seed: 'wing-r', others: () => [leader, wingL] })
    const mindL = new Mind(wingL, w.terrain, createJetPilot(wingL, w.terrain)!, { seed: 'wing-l', others: () => [leader, wingR] })
    const peers = [wingR, wingL]

    let minPairDist = Infinity
    let maxStationDistLate = 0
    let maxAltDiffLate = 0
    const leaderGoal: DriveGoal = { x: 0, z: -1100, speed: 44, altitude: 45, special: true, keepWings: true, matchSpeed: 44 }

    try {
      const steps = Math.round(12 / FIXED_DT)
      for (let i = 0; i < steps; i++) {
        leaderPilot.drive(leaderGoal, leader.input, FIXED_DT)
        mindR.stepFormation(leader, 0, peers, FIXED_DT, wingR.input)
        mindL.stepFormation(leader, 1, peers, FIXED_DT, wingL.input)

        leader.fixedUpdate(FIXED_DT); wingR.fixedUpdate(FIXED_DT); wingL.fixedUpdate(FIXED_DT)
        w.world.step()
        leader.postPhysics(FIXED_DT); wingR.postPhysics(FIXED_DT); wingL.postPhysics(FIXED_DT)

        const lp = leader.body.translation(), rp = wingR.body.translation(), lfp = wingL.body.translation()
        const dLR = Math.hypot(rp.x - lfp.x, rp.y - lfp.y, rp.z - lfp.z)
        const dL = Math.hypot(lp.x - lfp.x, lp.y - lfp.y, lp.z - lfp.z)
        const dR = Math.hypot(lp.x - rp.x, lp.y - rp.y, lp.z - rp.z)
        minPairDist = Math.min(minPairDist, dLR, dL, dR)

        if (i >= Math.round(6 / FIXED_DT)) {
          maxStationDistLate = Math.max(maxStationDistLate, Math.hypot(rp.x - lp.x, rp.z - lp.z), Math.hypot(lfp.x - lp.x, lfp.z - lp.z))
          maxAltDiffLate = Math.max(maxAltDiffLate, Math.abs(rp.y - lp.y), Math.abs(lfp.y - lp.y))
        }
      }
      const lp = leader.body.translation(), rp = wingR.body.translation(), lfp = wingL.body.translation()
      expect(wingR.input.special).toBe(true)
      expect(wingL.input.special).toBe(true)
      expect(rp.x).toBeGreaterThan(lp.x + 4)
      expect(lfp.x).toBeLessThan(lp.x - 4)
      expect(minPairDist).toBeGreaterThan(6)
      expect(maxStationDistLate).toBeLessThan(65)
      expect(maxAltDiffLate).toBeLessThan(16)
    } finally {
      leader.dispose(); wingR.dispose(); wingL.dispose()
      w.free()
    }
  }, 30_000)

  it('executes high-speed overhead passes above a ground player and winged chases of airborne jets', () => {
    const w = testWorld(() => 0, 2400, 12)
    const groundTarget = new MiraBuggy(w.game, w.terrain, new THREE.Vector3(0, 1, -240))
    const passJet = new Jet(w.game, w.terrain, new THREE.Vector3(0, 34, 40), 0)
    passJet.isLocal = false
    passJet.body.setLinvel({ x: 0, y: 0, z: -38 }, true)
    const passMind = new Mind(passJet, w.terrain, createJetPilot(passJet, w.terrain)!, { seed: 'overhead-pass' })
    passMind.pursue(groundTarget, 20)

    const preyJet = new Jet(w.game, w.terrain, new THREE.Vector3(40, 42, -80), -0.3)
    const hunterJet = new Jet(w.game, w.terrain, new THREE.Vector3(0, 40, 80), 0)
    preyJet.isLocal = hunterJet.isLocal = false
    preyJet.body.setLinvel({ x: 10, y: 0, z: -36 }, true)
    hunterJet.body.setLinvel({ x: 0, y: 0, z: -40 }, true)
    const preyPilot = createJetPilot(preyJet, w.terrain)
    const hunterMind = new Mind(hunterJet, w.terrain, createJetPilot(hunterJet, w.terrain)!, { seed: 'dogfight', others: () => [preyJet] })
    hunterMind.pursue(preyJet, 20)

    let minPassGroundDist = Infinity
    let minPassAlt = Infinity
    let passWinged = 0
    let hunterWinged = 0
    let hunterMinPair = Infinity

    try {
      const steps = Math.round(9 / FIXED_DT)
      for (let i = 0; i < steps; i++) {
        passMind.step(FIXED_DT, passJet.input)
        preyPilot.drive({ x: 400, z: -900, speed: 38, altitude: 42, special: true, keepWings: true, matchSpeed: 38 }, preyJet.input, FIXED_DT)
        hunterMind.step(FIXED_DT, hunterJet.input)

        passJet.fixedUpdate(FIXED_DT); preyJet.fixedUpdate(FIXED_DT); hunterJet.fixedUpdate(FIXED_DT)
        w.world.step()
        passJet.postPhysics(FIXED_DT); preyJet.postPhysics(FIXED_DT); hunterJet.postPhysics(FIXED_DT)

        if (passJet.input.special) passWinged += FIXED_DT
        if (hunterJet.input.special) hunterWinged += FIXED_DT
        const pp = passJet.body.translation(), gp = groundTarget.body.translation()
        minPassGroundDist = Math.min(minPassGroundDist, Math.hypot(pp.x - gp.x, pp.z - gp.z))
        minPassAlt = Math.min(minPassAlt, pp.y)
        const hp = hunterJet.body.translation(), qp = preyJet.body.translation()
        hunterMinPair = Math.min(hunterMinPair, Math.hypot(hp.x - qp.x, hp.y - qp.y, hp.z - qp.z))
      }
      expect(passWinged).toBeGreaterThan(4)
      expect(minPassGroundDist).toBeLessThan(85)
      expect(minPassAlt).toBeGreaterThan(12)
      expect(hunterWinged).toBeGreaterThan(4)
      expect(hunterMinPair).toBeGreaterThan(5)
    } finally {
      groundTarget.dispose(); passJet.dispose(); preyJet.dispose(); hunterJet.dispose()
      w.free()
    }
  }, 30_000)
})
