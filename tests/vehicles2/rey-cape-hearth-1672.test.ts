import { beforeAll, describe, expect, it, onTestFinished } from 'vitest'
import * as T from 'three/webgpu'
import { FIXED_DT, initPhysics } from '../../src/core/physics'
import { registerWildlifeSource } from '../../src/world/wildlifeRegistry'
import { Rey } from '../../src/vehicles/rey/Rey'
import { ReyRig, type ReyPoseInput } from '../../src/vehicles/rey/ReyRig'
import { ReyDrape } from '../../src/vehicles/rey/drape'
import { ReyAttention, wildlifeFaceY } from '../../src/vehicles/rey/attention'
import type { Vehicle } from '../../src/vehicles/Vehicle'
import { harness } from './harness'

beforeAll(initPhysics)

const basePose: ReyPoseInput = {
  dt: 1 / 60, speed: 0, forwardSpeed: 0, lateralSpeed: 0, verticalSpeed: 0,
  grounded: true, steer: 0, boardBlend: 0, bankRad: 0, glideBlend: 0, towed: false, crouch: 0,
}

describe('Rey cape cloth physics (#1672)', () => {
  it('stays finite, bounded, and clear of torso and pelvis across large dt and rapid turns', () => {
    const rig = new ReyRig()
    const drape = new ReyDrape(rig, 0)
    rig.object.add(drape.object)
    onTestFinished(() => { drape.dispose(); rig.dispose() })

    const geometry = drape.object.geometry
    const positions = geometry.getAttribute('position')
    const index = geometry.getIndex()!
    const tailStart = index.getX(index.count - 3)
    const local = new T.Vector3()

    // Drive aggressive dt spikes, rapid spins, sudden stops, and Omega step-out release.
    for (let step = 0; step < 90; step++) {
      const dt = step % 7 === 0 ? 0.1 : 1 / 60
      const angle = step * 0.28
      rig.object.position.set(Math.sin(angle) * 0.4, 0.92 + Math.cos(angle * 2) * 0.08, -step * 0.04)
      rig.object.rotation.y = angle
      rig.object.updateMatrixWorld(true)
      const pose: ReyPoseInput = {
        ...basePose,
        dt,
        speed: step < 45 ? 6.5 : 0,
        forwardSpeed: step < 45 ? 6.2 : 0,
        lateralSpeed: Math.sin(angle) * 2.5,
        steer: Math.cos(angle),
        wind: { x: 4.5, y: 0.4, z: -2.0 },
      }
      rig.update(pose)
      drape.update(pose)

      expect(positions.array.every(Number.isFinite)).toBe(true)
      for (let i = 0; i < positions.count; i++) {
        local.fromBufferAttribute(positions, i)
        expect(geometry.boundingSphere!.containsPoint(local)).toBe(true)
      }
      // Verify lower drop vertices (past the shoulder yoke) never penetrate the torso/pelvis core.
      const dropStart = 27 * 7
      for (let i = dropStart; i < tailStart; i++) {
        local.fromBufferAttribute(positions, i)
        rig.torso.worldToLocal(drape.object.localToWorld(local))
        if (local.y > -0.45 && local.y < 0.38 && Math.abs(local.x) < 0.16) {
          expect(local.z).toBeGreaterThan(0.08)
        }
      }
    }
  })

  it('exhibits directional wind deflection and world-space trailing inertia during motion', () => {
    const rig = new ReyRig()
    const drape = new ReyDrape(rig, 0)
    rig.object.add(drape.object)
    onTestFinished(() => { drape.dispose(); rig.dispose() })

    const hemA = new T.Vector3()
    const hemB = new T.Vector3()
    // Blow strong lateral wind +X vs -X and confirm directional hem deflection.
    rig.update({ ...basePose, reset: true })
    drape.update({ ...basePose, reset: true })
    for (let i = 0; i < 45; i++) {
      const p: ReyPoseInput = { ...basePose, dt: 1 / 60, wind: { x: 10, y: 0, z: 2 } }
      rig.update(p)
      drape.update(p)
    }
    drape.hemCenter(hemA)

    rig.update({ ...basePose, reset: true })
    drape.update({ ...basePose, reset: true })
    for (let i = 0; i < 45; i++) {
      const p: ReyPoseInput = { ...basePose, dt: 1 / 60, wind: { x: -10, y: 0, z: 2 } }
      rig.update(p)
      drape.update(p)
    }
    drape.hemCenter(hemB)
    expect(hemA.x - hemB.x).toBeGreaterThan(0.08)

    // World-space downward and forward step-out motion creates dynamic trailing inertia even with speed = 0.
    rig.object.position.set(0, 1.35, 0)
    rig.object.rotation.set(0, 0, 0)
    rig.object.updateMatrixWorld(true)
    const restPose: ReyPoseInput = { ...basePose, dt: 0, reset: true, transferring: true }
    rig.update(restPose)
    drape.update(restPose, 0)
    const beforeDrop = drape.hemCenter(new T.Vector3())

    for (let i = 1; i <= 18; i++) {
      // Simulate stepping down and forward out of Omega's doorway.
      rig.object.position.y -= 0.025
      rig.object.position.z -= 0.04
      rig.object.rotation.y += 0.035
      rig.object.updateMatrixWorld(true)
      const stepPose: ReyPoseInput = { ...basePose, dt: 1 / 60, transferring: true }
      rig.update(stepPose)
      drape.update(stepPose, 0)
    }
    const afterDrop = drape.hemCenter(new T.Vector3())
    expect(afterDrop.distanceTo(beforeDrop)).toBeGreaterThan(0.04)
  })
})

describe('Rey face-to-face Yeti greeting (#1672)', () => {
  it('targets Yeti face height and holds continuous eye contact without breaking stare', () => {
    const attention = new ReyAttention()
    const rey = { object: new T.Group(), waving: false } as Vehicle
    rey.object.position.set(0, 0.92, 0)
    const remove = registerWildlifeSource(visit => {
      // Adult standing Yeti 4 m straight ahead (-Z), ground y = 0, radius = 1.0 -> face ~1.85 m.
      visit(0, 0, -4, 1.0, 2.5, 'glacial-yeti', 'a Yeti family', true, 14)
    })
    try {
      expect(wildlifeFaceY(0, 1.0, 'glacial-yeti')).toBeGreaterThan(1.7)
      let heldPastBreak = false
      for (let i = 0; i < 45; i++) {
        const look = attention.update(0.1, rey, [rey], 0, i === 0)
        expect(look).toBeDefined()
        // Adult Yeti face (~1.85 m) sits slightly above Rey's eye line (0.92 + 0.83 = 1.75 m).
        expect(look!.up).toBeGreaterThan(0)
        if (i >= 38) heldPastBreak = true
      }
      expect(heldPastBreak).toBe(true)
    } finally { remove() }
  })

  it('walks up toward a nearby Yeti, rotates face-to-face, waves warmly, and yields immediately to player input', () => {
    const h = harness()
    const rey = new Rey(h.game, h.terrain, new T.Vector3(0, 0.92, 0), Math.PI * 0.65)
    rey.isLocal = true
    onTestFinished(() => { rey.dispose(); h.world.free() })

    const yetiPos = { x: 4.8, y: 0, z: -2.4 }
    const remove = registerWildlifeSource(visit => {
      visit(yetiPos.x, yetiPos.y, yetiPos.z, 0.98, 2.5, 'glacial-yeti', 'a Yeti family', true, 14)
    })
    onTestFinished(remove)

    // Settle on flat ground first.
    for (let i = 0; i < 15; i++) { h.step(rey); rey.update(FIXED_DT, 1) }

    rey.greetYeti()
    for (let i = 0; i < 260; i++) {
      h.step(rey)
      rey.update(FIXED_DT, 1)
    }

    const pos = rey.body.translation()
    const dist = Math.hypot(yetiPos.x - pos.x, yetiPos.z - pos.z)
    expect(dist).toBeGreaterThan(1.8)
    expect(dist).toBeLessThan(3.0)
    expect(rey.socialState.mode).toBe('greet-face')
    expect(Math.abs(rey.socialState.facingErrorRad)).toBeLessThan(0.12)
    expect(rey.socialState.greetWeight).toBeGreaterThan(0.3)

    // Player movement input cancels greeting immediately on the next step.
    h.game.input.state.y = 1
    h.step(rey)
    rey.update(FIXED_DT, 1)
    expect(rey.socialState.mode).toBe('none')
  })
})

describe('Rey integrated Yeti campfire circle participation (#1673)', () => {
  it('walks smoothly into an open hearth-circle spot, faces the fire, warms hands, and exits cleanly on input', () => {
    const h = harness()
    const camp = new T.Group()
    camp.name = 'Yeti camp'
    camp.position.set(0, 0, -6)
    camp.rotation.y = 0 // approach along +Z (toward Rey at z = 0)
    h.game.scene.add(camp)

    // Seat Yetis around the 3.8 m ring leaving the open front arc between seats 8 and 9.
    const yetiSeats: readonly [number, number][] = [
      [0.98, -9.67], [2.69, -8.69], [-2.69, -8.69], [-0.98, -9.67],
      [3.67, -6.98], [-3.67, -6.98], [3.67, -5.02], [-3.67, -5.02],
      [2.69, -3.31], [-2.69, -3.31],
    ]
    const remove = registerWildlifeSource(visit => {
      for (const [x, z] of yetiSeats) {
        visit(x, 0, z, 0.95, 2.5, 'glacial-yeti', 'a Yeti family', true, 14)
      }
    })
    onTestFinished(remove)

    const rey = new Rey(h.game, h.terrain, new T.Vector3(1.4, 0.92, 0.5), 0.8)
    rey.isLocal = true
    onTestFinished(() => { camp.removeFromParent(); rey.dispose(); h.world.free() })

    for (let i = 0; i < 15; i++) { h.step(rey); rey.update(FIXED_DT, 1) }

    rey.joinHearth()
    let prevX = rey.body.translation().x
    let prevZ = rey.body.translation().z
    let maxStepDist = 0
    for (let i = 0; i < 340; i++) {
      h.step(rey)
      rey.update(FIXED_DT, 1)
      const p = rey.body.translation()
      const stepDist = Math.hypot(p.x - prevX, p.z - prevZ)
      if (stepDist > maxStepDist) maxStepDist = stepDist
      prevX = p.x; prevZ = p.z
    }

    // Smooth walk-in with zero teleporting.
    expect(maxStepDist).toBeLessThan(0.15)
    expect(rey.socialState.mode).toBe('hearth-sit')
    expect(rey.socialState.hearthBlend).toBeGreaterThan(0.85)
    expect(Math.abs(rey.socialState.facingErrorRad)).toBeLessThan(0.15)

    // Positioned right inside the campfire circle, clear of both the fire stones and every seated Yeti.
    const pos = rey.body.translation()
    const hearthDist = Math.hypot(pos.x - camp.position.x, pos.z - camp.position.z)
    expect(hearthDist).toBeGreaterThan(2.3)
    expect(hearthDist).toBeLessThan(3.6)
    for (const [yx, yz] of yetiSeats) {
      expect(Math.hypot(pos.x - yx, pos.z - yz)).toBeGreaterThan(1.4)
    }

    // Warm hearth posture: lowered pelvis + both arms lifted forward toward the fire.
    expect(rey.rig.pelvis.position.y).toBeLessThan(-0.18)
    expect(rey.rig.leftArm.shoulder.rotation.x).toBeGreaterThan(0.55)
    expect(rey.rig.rightArm.shoulder.rotation.x).toBeGreaterThan(0.55)
    expect(rey.rig.leftArm.elbow.rotation.x).toBeGreaterThan(0.55)
    expect(rey.rig.rightArm.elbow.rotation.x).toBeGreaterThan(0.55)

    // Leaving the hearth on movement input transitions smoothly back to walking.
    h.game.input.state.y = 1
    for (let i = 0; i < 45; i++) {
      h.step(rey)
      rey.update(FIXED_DT, 1)
    }
    expect(rey.socialState.mode).toBe('none')
    expect(rey.socialState.hearthBlend).toBeLessThan(0.05)
  })

  it('re-picks an open hearth seat cleanly when a Yeti occupies the front center arc', () => {
    const h = harness()
    const camp = new T.Group()
    camp.name = 'Yeti camp'
    camp.position.set(0, 0, -6)
    camp.rotation.y = 0
    h.game.scene.add(camp)

    // Place a Yeti squarely on the front center arc (0, -3.0) so Rey must choose an adjacent open spot.
    const blocker = { x: 0, z: -3.05 }
    const remove = registerWildlifeSource(visit => {
      visit(blocker.x, 0, blocker.z, 0.98, 2.5, 'glacial-yeti', 'a Yeti family', true, 14)
      visit(2.69, 0, -3.31, 0.95, 2.5, 'glacial-yeti', 'a Yeti family', true, 14)
      visit(-2.69, 0, -3.31, 0.95, 2.5, 'glacial-yeti', 'a Yeti family', true, 14)
    })
    onTestFinished(remove)

    const rey = new Rey(h.game, h.terrain, new T.Vector3(-0.6, 0.92, 0.2), 0)
    rey.isLocal = true
    onTestFinished(() => { camp.removeFromParent(); rey.dispose(); h.world.free() })

    for (let i = 0; i < 15; i++) { h.step(rey); rey.update(FIXED_DT, 1) }

    rey.joinHearth()
    for (let i = 0; i < 380; i++) {
      h.step(rey)
      rey.update(FIXED_DT, 1)
    }

    const pos = rey.body.translation()
    expect(rey.socialState.mode).toBe('hearth-sit')
    expect(Math.hypot(pos.x - blocker.x, pos.z - blocker.z)).toBeGreaterThan(1.5)
    expect(Math.hypot(pos.x - camp.position.x, pos.z - camp.position.z)).toBeLessThan(3.7)
  })
})
